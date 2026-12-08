import { readdir, readFile, realpath, rm, stat } from "node:fs/promises";
import path from "node:path";
import type { AgentPanel, ProjectState } from "../shared/contracts.js";
import { AGENT_PANELS_DIRECTORY } from "../shared/project-layout.js";
import { realFolders } from "./project-layout.js";

// Agent-built game panels live in `.ohmygame/panels/<id>/` with an optional
// `panel.json` manifest (`{ title, description?, entry? }`) and an HTML entry
// (`index.html` by default). The daemon reads and inlines local sibling CSS/JS
// safely so the renderer can host each panel inside a sandboxed srcDoc iframe
// with zero daemon-token exposure and live bidirectional messaging to the game.

export const AGENT_PANEL_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
const MAX_PANELS = 32;
const MAX_HTML_BYTES = 1024 * 1024;
const MAX_ASSET_BYTES = 512 * 1024;
const MAX_TITLE = 80;
const MAX_DESCRIPTION = 300;

type Project = Pick<ProjectState, "id" | "workspacePath">;

export class AgentPanelError extends Error {}

function titleFromId(id: string): string {
  return id
    .split("-")
    .filter(Boolean)
    .map((part) => part[0]!.toUpperCase() + part.slice(1))
    .join(" ");
}

function safeRelativeEntry(entry: unknown): string {
  if (typeof entry !== "string" || !entry.trim()) return "index.html";
  const normalized = entry.replace(/\\/g, "/").replace(/^\.\//, "");
  if (!normalized || normalized.startsWith("/") || normalized.split("/").some((segment) => !segment || segment === "." || segment === "..")) {
    throw new AgentPanelError("Panel entry must be a relative path inside the panel folder.");
  }
  return normalized;
}

async function panelsRoot(project: Project): Promise<string | undefined> {
  if (!(await realFolders(project.workspacePath, AGENT_PANELS_DIRECTORY))) {
    throw new AgentPanelError("Panels folder cannot point outside the project.");
  }
  try {
    const workspace = await realpath(project.workspacePath);
    const folder = await realpath(path.join(workspace, AGENT_PANELS_DIRECTORY));
    if (folder !== workspace && !folder.startsWith(`${workspace}${path.sep}`)) {
      throw new AgentPanelError("Panels folder cannot point outside the project.");
    }
    return folder;
  } catch (error) {
    if (error instanceof AgentPanelError) throw error;
    return undefined;
  }
}

async function resolveInside(root: string, relativePath: string): Promise<string | undefined> {
  const candidate = path.resolve(root, relativePath);
  if (candidate !== root && !candidate.startsWith(`${root}${path.sep}`)) return undefined;
  let real: string;
  try {
    real = await realpath(candidate);
  } catch {
    return undefined;
  }
  if (real !== root && !real.startsWith(`${root}${path.sep}`)) return undefined;
  return real;
}

function panelBridgeScript(panelId: string): string {
  return `<script>(()=>{const id=${JSON.stringify(panelId)};const listeners=new Set();window.addEventListener("message",(e)=>{const d=e.data;if(!d||d.type!=="manfred:panel:from-game"||d.panelId!==id)return;for(const fn of listeners){try{fn(d.payload);}catch{}}});window.manfredPanel={panelId:id,sendToGame(payload){window.parent.postMessage({type:"manfred:panel:to-game",panelId:id,payload},"*");},onGameMessage(fn){if(typeof fn==="function"){listeners.add(fn);return()=>listeners.delete(fn);}return()=>{};}};})();</script>`;
}

function injectBridge(html: string, panelId: string): string {
  const script = panelBridgeScript(panelId);
  if (/<head(?:\s[^>]*)?>/i.test(html)) return html.replace(/<head(?:\s[^>]*)?>/i, (match) => `${match}${script}`);
  if (/<html(?:\s[^>]*)?>/i.test(html)) return html.replace(/<html(?:\s[^>]*)?>/i, (match) => `${match}<head>${script}</head>`);
  return `${script}${html}`;
}

async function inlineLocalAssets(panelDir: string, entryDir: string, html: string): Promise<string> {
  const readLocal = async (href: string): Promise<string | undefined> => {
    if (!href || /^(?:[a-z]+:|\/\/|#)/i.test(href)) return undefined;
    const clean = href.split(/[?#]/)[0]!;
    if (!clean) return undefined;
    const resolved = await resolveInside(panelDir, path.relative(panelDir, path.resolve(entryDir, clean)));
    if (!resolved) return undefined;
    try {
      const info = await stat(resolved);
      if (!info.isFile() || info.size > MAX_ASSET_BYTES) return undefined;
      return await readFile(resolved, "utf8");
    } catch {
      return undefined;
    }
  };

  let output = html;
  const linkMatches = [...output.matchAll(/<link\b[^>]*rel=["']stylesheet["'][^>]*href=["']([^"']+)["'][^>]*\/?>|<link\b[^>]*href=["']([^"']+)["'][^>]*rel=["']stylesheet["'][^>]*\/?>/gi)];
  for (const match of linkMatches) {
    const href = match[1] ?? match[2] ?? "";
    const css = await readLocal(href);
    if (css !== undefined) {
      const safeCss = css.replace(/<\/style/gi, "<\\/style");
      output = output.replace(match[0], `<style>${safeCss}</style>`);
    }
  }

  const scriptMatches = [...output.matchAll(/<script\b([^>]*)src=["']([^"']+)["']([^>]*)>\s*<\/script>/gi)];
  for (const match of scriptMatches) {
    const src = match[2] ?? "";
    const js = await readLocal(src);
    if (js !== undefined) {
      const attrs = `${match[1] ?? ""} ${match[3] ?? ""}`.trim();
      const safeJs = js.replace(/<\/script/gi, "<\\/script");
      output = output.replace(match[0], `<script${attrs ? ` ${attrs}` : ""}>${safeJs}</script>`);
    }
  }
  return output;
}

export class AgentPanels {
  async list(project: Project): Promise<AgentPanel[]> {
    const root = await panelsRoot(project);
    if (!root) return [];
    let entries;
    try {
      entries = await readdir(root, { withFileTypes: true });
    } catch {
      return [];
    }
    const panels: AgentPanel[] = [];
    for (const entry of entries) {
      if (panels.length >= MAX_PANELS) break;
      if (!entry.isDirectory() || entry.isSymbolicLink() || !AGENT_PANEL_ID.test(entry.name)) continue;
      const panel = await this.#readManifest(root, entry.name);
      if (panel) panels.push(panel);
    }
    return panels.sort((a, b) => a.title.localeCompare(b.title) || a.id.localeCompare(b.id));
  }

  async readHtml(project: Project, panelId: string): Promise<{ panel: AgentPanel; html: string } | undefined> {
    if (!AGENT_PANEL_ID.test(panelId)) return undefined;
    const root = await panelsRoot(project);
    if (!root) return undefined;
    const panel = await this.#readManifest(root, panelId);
    if (!panel) return undefined;
    const panelDir = await resolveInside(root, panelId);
    if (!panelDir) return undefined;
    const entryFile = await resolveInside(panelDir, panel.entry);
    if (!entryFile) return undefined;
    let info;
    try {
      info = await stat(entryFile);
    } catch {
      return undefined;
    }
    if (!info.isFile() || info.size > MAX_HTML_BYTES) {
      throw new AgentPanelError("Panel HTML is missing or exceeds 1 MB.");
    }
    const rawHtml = await readFile(entryFile, "utf8");
    const inlined = await inlineLocalAssets(panelDir, path.dirname(entryFile), rawHtml);
    return { panel, html: injectBridge(inlined, panel.id) };
  }

  async remove(project: Project, panelId: string): Promise<boolean> {
    if (!AGENT_PANEL_ID.test(panelId)) return false;
    const root = await panelsRoot(project);
    if (!root) return false;
    const panelDir = await resolveInside(root, panelId);
    if (!panelDir) return false;
    await rm(panelDir, { recursive: true, force: true });
    return true;
  }

  async #readManifest(root: string, id: string): Promise<AgentPanel | undefined> {
    const panelDir = await resolveInside(root, id);
    if (!panelDir) return undefined;
    let title = titleFromId(id);
    let description: string | undefined;
    let entry = "index.html";
    let updatedMs = 0;

    const manifestPath = await resolveInside(panelDir, "panel.json");
    if (manifestPath) {
      try {
        const manifestStat = await stat(manifestPath);
        updatedMs = Math.max(updatedMs, manifestStat.mtimeMs);
        const parsed = JSON.parse(await readFile(manifestPath, "utf8")) as Record<string, unknown>;
        if (typeof parsed.title === "string" && parsed.title.trim()) {
          title = parsed.title.trim().slice(0, MAX_TITLE);
        }
        if (typeof parsed.description === "string" && parsed.description.trim()) {
          description = parsed.description.trim().slice(0, MAX_DESCRIPTION);
        }
        if (parsed.entry !== undefined) {
          entry = safeRelativeEntry(parsed.entry);
        }
      } catch {
        // Invalid manifest falls back to default index.html if present.
      }
    }

    const entryPath = await resolveInside(panelDir, entry);
    if (!entryPath) return undefined;
    try {
      const entryStat = await stat(entryPath);
      if (!entryStat.isFile()) return undefined;
      updatedMs = Math.max(updatedMs, entryStat.mtimeMs);
    } catch {
      return undefined;
    }

    return {
      id,
      title,
      ...(description ? { description } : {}),
      entry,
      updatedAt: new Date(updatedMs || Date.now()).toISOString(),
    };
  }
}
