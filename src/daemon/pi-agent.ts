import { randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { SettingsManager } from "@earendil-works/pi-coding-agent";
import { pluginCreatorSkill } from "./plugin-authoring.js";

/** Where @ohmygame/plugin-ui is: the desktop app names it, and a checkout has it in packages/. */
const PLUGIN_UI_DIRECTORY = process.env.OHMYGAME_PLUGIN_UI_DIR ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../packages/plugin-ui");
let skillFiles: Promise<Record<string, string>> | undefined;
/** The app's own Skills, such as game-design: the desktop app names the folder, and a checkout has it in skills/. */
const APP_SKILLS_DIRECTORY = process.env.OHMYGAME_APP_SKILLS_DIR ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../skills");

const pendingConfiguration = new Map<string, Promise<void>>();

export function isOhMyGameManagedPiPackage(source: string): boolean {
  return source === "npm:pi-mcp-adapter" || source.startsWith("npm:pi-mcp-adapter@");
}

export function withoutOhMyGameManagedPiPackages(
  packages: ReturnType<SettingsManager["getPackages"]>,
): ReturnType<SettingsManager["getPackages"]> {
  const retained = packages.filter((entry) => {
    const source = typeof entry === "string" ? entry : entry.source;
    return !isOhMyGameManagedPiPackage(source);
  });
  return retained.length === packages.length ? packages : retained;
}

export function ensureOhMyGamePiEnvironment(agentDir: string): Promise<void> {
  const directory = path.resolve(agentDir);
  const existing = pendingConfiguration.get(directory);
  if (existing) return existing;
  const configuration = configure(directory).finally(() => {
    if (pendingConfiguration.get(directory) === configuration) pendingConfiguration.delete(directory);
  });
  pendingConfiguration.set(directory, configuration);
  return configuration;
}

async function configure(agentDir: string): Promise<void> {
  await mkdir(agentDir, { recursive: true });
  await ensurePluginCreatorSkill(agentDir);
  await ensureAppSkills(agentDir);
}

/**
 * Copies each of the app's own Skills into the agent's Skills, where both
 * Manfred's agent and the coding agents find them, and removes files a Skill
 * no longer has. A Skill the app stops shipping stays until its folder is removed.
 */
export async function ensureAppSkills(agentDir: string, source = APP_SKILLS_DIRECTORY): Promise<void> {
  const entries = await readdir(source, { withFileTypes: true }).catch((cause: NodeJS.ErrnoException) => {
    if (cause.code === "ENOENT") return [];
    throw cause;
  });
  for (const entry of entries.filter((item) => item.isDirectory())) {
    const from = path.join(source, entry.name);
    const to = path.join(agentDir, "skills", entry.name);
    const files = await filesIn(from);
    for (const file of files) {
      const contents = await readFile(path.join(from, file), "utf8");
      const filePath = path.join(to, file);
      if (await readFile(filePath, "utf8").catch(() => undefined) === contents) continue;
      await mkdir(path.dirname(filePath), { recursive: true });
      await writeConfig(filePath, contents);
    }
    const kept = new Set(files);
    await Promise.all((await filesIn(to)).filter((file) => !kept.has(file)).map((file) => rm(path.join(to, file), { force: true })));
  }
}

/** Every file under a folder, by its path from there; none when the folder is missing. */
async function filesIn(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { recursive: true, withFileTypes: true }).catch((cause: NodeJS.ErrnoException) => {
    if (cause.code === "ENOENT") return [];
    throw cause;
  });
  return entries.filter((entry) => entry.isFile()).map((entry) => path.relative(directory, path.join(entry.parentPath, entry.name)));
}

async function ensurePluginCreatorSkill(agentDir: string): Promise<void> {
  const directory = path.join(agentDir, "skills", "plugin-creator");
  const files = await (skillFiles ??= pluginCreatorSkill(PLUGIN_UI_DIRECTORY));
  for (const [name, contents] of Object.entries(files)) {
    const filePath = path.join(directory, name);
    await mkdir(path.dirname(filePath), { recursive: true });
    try {
      if (await readFile(filePath, "utf8") === contents) continue;
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code !== "ENOENT") throw cause;
    }
    await writeConfig(filePath, contents);
  }
  // References an older app wrote and this one doesn't.
  const references = await readdir(path.join(directory, "references")).catch(() => []);
  await Promise.all(references
    .filter((name) => !(`references/${name}` in files))
    .map((name) => rm(path.join(directory, "references", name), { recursive: true, force: true })));
}

async function writeConfig(filePath: string, contents: string): Promise<void> {
  const temporaryPath = `${filePath}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporaryPath, contents, { mode: 0o600, flag: "wx" });
    await rename(temporaryPath, filePath);
  } finally {
    await rm(temporaryPath, { force: true }).catch(() => undefined);
  }
}
