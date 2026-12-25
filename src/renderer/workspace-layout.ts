import { areaOf, movePanel, type AreaId, type AreaState, type Layout } from "./panel-layout.js";
import type { ProjectState, ProjectType } from "../shared/contracts.js";
import { supportsWebPreview } from "../shared/project-runtime.js";
import { t } from "./i18n.js";

// One layout for every project. A project type only names the panels it
// offers, in the order they open (the shape of a plugin's
// `projectTypes[].panels`); the host decides where they go. The person's
// arrangement is kept once and fitted to each project's panels, so moving the
// chat to the right holds everywhere.

const STORAGE_KEY = "ohmygame-workspace-layout";
const VERSION = 3;
const AREAS = ["left", "center", "right", "bottom"] as const;

export type WorkspacePanel = "chat" | "game" | "design" | "code" | "assets" | "sounds" | "canvas" | "plugin" | "browser";
/** What a built-in panel is called, on its tab and wherever it says something about itself. */
export function panelTitle(panel: WorkspacePanel): string {
  return panel === "code" || panel === "assets" ? t(`workspace.tab.${panel}`) : t(`panels.${panel}`);
}
/** A built-in panel, a plugin's as `plugin:<publisher/name>:<panel>`, or a conversation chat tab as `chat:<conversationId>`. */
export type ChatPanelId = `chat:${string}`;
export type PanelId = WorkspacePanel | `plugin:${string}` | ChatPanelId;

export function chatPanelId(conversationId: string): ChatPanelId {
  return `chat:${conversationId}`;
}

export function conversationIdOfPanel(panelId: string): string | undefined {
  return panelId.startsWith("chat:") ? panelId.slice(5) : undefined;
}

export function isChatPanel(panelId: string): boolean {
  return panelId === "chat" || panelId.startsWith("chat:");
}

/** One open chat tab in a project: its conversation and optional area override when split out. */
export interface ChatTabEntry {
  conversationId: string;
  area?: AreaId;
}

export interface ProjectChatTabsState {
  tabs: ChatTabEntry[];
  /** Active chat tab per area, keyed by AreaId. */
  activeByArea?: Partial<Record<AreaId, string>>;
  /** The open chat used last, which the project opens on. */
  focused?: string;
}

const CHAT_TABS_KEY_PREFIX = "ohmygame-project-chat-tabs:";

export function readProjectChatTabs(projectId: string): ProjectChatTabsState | undefined {
  try {
    const raw = JSON.parse(localStorage.getItem(`${CHAT_TABS_KEY_PREFIX}${projectId}`) ?? "null") as Partial<ProjectChatTabsState> | null;
    if (!raw || !Array.isArray(raw.tabs)) return undefined;
    const seen = new Set<string>();
    const tabs: ChatTabEntry[] = [];
    for (const item of raw.tabs) {
      if (!item || typeof item.conversationId !== "string" || !item.conversationId || seen.has(item.conversationId)) continue;
      seen.add(item.conversationId);
      const area = item.area && (AREAS as readonly string[]).includes(item.area) ? item.area : undefined;
      tabs.push(area ? { conversationId: item.conversationId, area } : { conversationId: item.conversationId });
    }
    const activeByArea: Partial<Record<AreaId, string>> = {};
    if (raw.activeByArea && typeof raw.activeByArea === "object") {
      for (const area of AREAS) {
        const value = raw.activeByArea[area];
        if (typeof value === "string" && seen.has(value)) activeByArea[area] = value;
      }
    }
    const focused = typeof raw.focused === "string" && seen.has(raw.focused) ? raw.focused : undefined;
    return { tabs, ...(Object.keys(activeByArea).length ? { activeByArea } : {}), ...(focused ? { focused } : {}) };
  } catch {
    return undefined;
  }
}

export function saveProjectChatTabs(projectId: string, state: ProjectChatTabsState): void {
  try {
    localStorage.setItem(`${CHAT_TABS_KEY_PREFIX}${projectId}`, JSON.stringify(state));
  } catch { /* Tabs still work without storage. */ }
}

/** The chat a project opens on: of the tabs left open that still exist, the one used last. */
export function lastOpenChat(state: ProjectChatTabsState | undefined, available: ReadonlySet<string>): string | undefined {
  const open = (state?.tabs ?? []).map((tab) => tab.conversationId).filter((id) => available.has(id));
  // Tabs saved before the last one used was kept go by what each area showed.
  return [state?.focused, ...AREAS.map((area) => state?.activeByArea?.[area]), open[0]].find((id) => id && open.includes(id));
}

/**
 * Expands the shared layout's `"chat"` slot into the project's open `chat:<id>`
 * tabs, placing any tab dragged to another area where the user put it.
 */
export function expandChatLayout(
  base: Layout,
  chatTabs: readonly ChatTabEntry[],
  activeByArea?: Partial<Record<AreaId, string>>,
  focusedConversationId?: string,
): Layout {
  const baseChatArea = areaOf(base, "chat");
  if (!chatTabs.length || !baseChatArea) return base;
  const byArea: Record<AreaId, ChatTabEntry[]> = { left: [], center: [], right: [], bottom: [] };
  for (const tab of chatTabs) {
    const target = tab.area ?? baseChatArea;
    byArea[target].push(tab);
  }
  const next: Layout = { ...base };
  for (const id of AREAS) {
    const areaChatIds = byArea[id].map((tab) => chatPanelId(tab.conversationId));
    const panels: string[] = [];
    let inserted = false;
    for (const panel of base[id].panels) {
      if (panel === "chat") {
        panels.push(...areaChatIds);
        inserted = true;
      } else {
        panels.push(panel);
      }
    }
    if (!inserted && areaChatIds.length) panels.push(...areaChatIds);
    const preferredChatId = activeByArea?.[id] ? chatPanelId(activeByArea[id]!) : undefined;
    const focusedChatId = focusedConversationId ? chatPanelId(focusedConversationId) : undefined;
    let active = base[id].active;
    if (preferredChatId && areaChatIds.includes(preferredChatId)) {
      active = preferredChatId;
    } else if (active === "chat") {
      active = (focusedChatId && areaChatIds.includes(focusedChatId) ? focusedChatId : undefined)
        ?? areaChatIds[0]
        ?? panels[0];
    } else if (!active || !panels.includes(active)) {
      active = panels[0];
    }
    next[id] = { ...base[id], panels, active };
  }
  return next;
}

/**
 * Collapses a live layout containing `chat:<id>` panels back into a shared base
 * layout (with at most one `"chat"` slot) plus the project's ordered chat tabs.
 */
export function collapseChatLayout(
  layout: Layout,
  previousChatArea: AreaId = "left",
): { base: Layout; chatTabs: ChatTabEntry[]; activeByArea: Partial<Record<AreaId, string>> } {
  const areasWithChat = AREAS.filter((id) => layout[id].panels.some((panel) => !!conversationIdOfPanel(panel)));
  const primaryArea = areasWithChat.includes(previousChatArea) ? previousChatArea : areasWithChat[0];
  const chatTabs: ChatTabEntry[] = [];
  const activeByArea: Partial<Record<AreaId, string>> = {};
  const base: Layout = { ...layout };

  for (const id of AREAS) {
    const panels: string[] = [];
    let insertedPlaceholder = false;
    for (const panel of layout[id].panels) {
      const convId = conversationIdOfPanel(panel);
      if (convId) {
        chatTabs.push(id === primaryArea ? { conversationId: convId } : { conversationId: convId, area: id });
        if (id === primaryArea && !insertedPlaceholder) {
          panels.push("chat");
          insertedPlaceholder = true;
        }
      } else {
        panels.push(panel);
      }
    }
    const rawActive = layout[id].active;
    const activeConv = rawActive ? conversationIdOfPanel(rawActive) : undefined;
    if (activeConv) activeByArea[id] = activeConv;
    let baseActive = rawActive;
    if (activeConv) {
      baseActive = id === primaryArea ? "chat" : panels[0];
    } else if (baseActive && !panels.includes(baseActive)) {
      baseActive = panels[0];
    }
    base[id] = { ...layout[id], panels, active: baseActive };
  }

  return { base, chatTabs, activeByArea };
}
/** Where plugin panels open, from their manifests; built-in panels need none. */
export type PanelHomes = Readonly<Record<string, AreaId>>;
/** Plugin panels whose manifests say they open only when asked to. */
export type OnRequestPanels = ReadonlySet<PanelId>;
export type Preset = "default" | "art" | "code";

/**
 * The panels each built-in type offers. A Godot plugin will name its own.
 * Design is the game design document; Canvas is the asset canvas beside it.
 */
const TYPE_PANELS: Record<ProjectType, readonly WorkspacePanel[]> = {
  "web-game": ["chat", "game", "design", "canvas", "code", "assets", "sounds"],
  general: ["chat", "game", "design", "canvas", "code", "assets", "sounds"],
  "godot-game": ["chat", "game", "design", "canvas", "code", "assets", "sounds"],
  "asset-canvas": ["chat", "canvas", "code"],
  // A plugin workspace: its Overview, then its files.
  plugin: ["chat", "plugin", "code"],
};

/**
 * The panels a project offers: its type's, less the game where it has no
 * preview, unless `withGame` adds it back for a General project that can
 * have one (`gamePanelAddable`).
 */
export function panelsOf(project: Pick<ProjectState, "type"> & Parameters<typeof supportsWebPreview>[0], withGame = false): WorkspacePanel[] {
  const panels = TYPE_PANELS[project.type].filter((panel) => panel !== "game" || supportsWebPreview(project) || (withGame && gamePanelAddable(project)));
  return browserAvailable() ? [...panels, "browser"] : panels;
}

/** The Browser panel shows pages in native views, which only the desktop app has. */
function browserAvailable(): boolean {
  return typeof window !== "undefined" && !!window.ohMyGameDesktop?.browser;
}

/** Panels every project offers but none opens until the person does, from a + menu or the agent. */
const OPENED_ON_REQUEST: ReadonlySet<PanelId> = new Set<PanelId>(["browser"]);
const opensOnRequest = (panel: PanelId, onRequest?: OnRequestPanels) => OPENED_ON_REQUEST.has(panel) || !!onRequest?.has(panel);

/**
 * Whether the person can add the Game panel to a project that doesn't offer
 * it: a General project with Web preview off, which the panel then says how
 * to turn on. A plugin's type whose game runs outside OhMyGame can't have one.
 */
export function gamePanelAddable(project: Pick<ProjectState, "type"> & Parameters<typeof supportsWebPreview>[0]): boolean {
  return project.type === "general" && project.pluginType?.preview !== "native" && !supportsWebPreview(project);
}

/** Where a panel opens when it isn't in the layout. */
export const homeOf = (panel: PanelId, homes?: PanelHomes): AreaId => homes?.[panel] ?? (isChatPanel(panel) ? "left" : "center");

/** The presets that make sense for these panels: Art and Code put the canvas or the code first. */
export function presetsFor(offered: readonly PanelId[]): Preset[] {
  const code = offered.includes("code");
  return ["default", ...(code && offered.includes("canvas") ? ["art" as const] : []), ...(code ? ["code" as const] : [])];
}

const area = (panels: PanelId[], size: number): AreaState => ({ panels, active: panels[0], size });

/**
 * The chat on the left and the rest in the middle in the type's order, the
 * first in front. A project without a game opens on its
 * code. Art and Code bring the canvas or the code forward. Plugin panels
 * open in the areas their plugins name, except those that open on request.
 */
export function presetLayout(preset: Preset, allOffered: readonly PanelId[], homes?: PanelHomes, onRequest?: OnRequestPanels): Layout {
  const offered = allOffered.filter((panel) => !opensOnRequest(panel, onRequest));
  let middle = offered.filter((panel) => homeOf(panel, homes) === "center");
  // A project with nothing to play opens on its code, unless it is a canvas.
  const playable = middle.includes("game");
  const first: PanelId | undefined = preset === "art" ? "canvas" : preset === "code" || (!playable && offered.includes("design")) ? "code" : undefined;
  if (first && middle.includes(first)) middle = [first, ...middle.filter((panel) => panel !== first)];
  return {
    left: area(offered.filter((panel) => homeOf(panel, homes) === "left"), 380),
    center: area(middle, 0),
    right: area(offered.filter((panel) => homeOf(panel, homes) === "right"), 280),
    bottom: area(offered.filter((panel) => homeOf(panel, homes) === "bottom"), 240),
  };
}

/** While the project loads: the chat where it opens, and nothing in the middle yet. */
export function loadingLayout(): Layout {
  return presetLayout("default", ["chat"]);
}

/** A saved arrangement, with every panel it knew about, closed ones included. */
export interface SavedLayout {
  layout: Layout;
  known: readonly string[];
}

export function readLayout(): SavedLayout | undefined {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}") as { version?: number } & Partial<SavedLayout>;
    return saved.version === VERSION && saved.layout && validLayout(saved.layout) && Array.isArray(saved.known)
      ? { layout: saved.layout, known: saved.known }
      : undefined;
  } catch {
    return undefined;
  }
}

export function saveLayout(saved: SavedLayout): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ version: VERSION, ...saved }));
  } catch { /* The layout still works without storage. */ }
}

/** What a project opens with: the saved arrangement, or the default. */
export function openingLayout(offered: readonly PanelId[], homes?: PanelHomes, onRequest?: OnRequestPanels): SavedLayout {
  const saved = readLayout();
  if (saved) return saved;
  const layout = presetLayout("default", offered, homes, onRequest);
  // compat: since beta.5.1, remove from beta.7 and 2026-12-03. The ohmygame:chat-layout setting.
  // The chat-side setting this replaced still decides where the chat first opens.
  if (!legacyChatRight() || !layout.left.panels.includes("chat")) return { layout, known: [] };
  const moved = movePanel(layout, "chat", "right");
  return { layout: { ...moved, right: { ...moved.right, size: layout.left.size } }, known: [] };
}

function legacyChatRight(): boolean {
  try {
    return localStorage.getItem("ohmygame:chat-layout") === "right";
  } catch {
    return false;
  }
}

function validLayout(layout: Layout): boolean {
  return AREAS.every((id) => {
    const value = layout[id] as AreaState | undefined;
    return !!value && Array.isArray(value.panels) && typeof value.size === "number";
  });
}

/**
 * The saved layout with the panels this project offers. Panels it doesn't offer
 * are left out, and an area whose tab was one of them shows the default's tab.
 * A panel the saved layout never knew (one of another type, or the game once a
 * preview turns on) opens where the default puts it, unless it opens on
 * request; panels the person closed stay closed.
 */
export function fitLayout(saved: SavedLayout, offered: readonly PanelId[], fallback: Layout, onRequest?: OnRequestPanels): Layout {
  const placed = new Set<string>();
  const next = { ...saved.layout };
  for (const id of AREAS) {
    const panels = saved.layout[id].panels.filter((panel) => offered.includes(panel as PanelId) && !placed.has(panel));
    panels.forEach((panel) => placed.add(panel));
    const active = [saved.layout[id].active, fallback[id].active].find((panel) => panel && panels.includes(panel));
    next[id] = { ...saved.layout[id], panels, active };
  }
  // New panels follow the default's order.
  const order = new Set([...AREAS.flatMap((id) => fallback[id].panels as PanelId[]), ...offered]);
  for (const panel of order) {
    if (!offered.includes(panel) || placed.has(panel) || saved.known.includes(panel) || opensOnRequest(panel, onRequest)) continue;
    const home = AREAS.find((id) => fallback[id].panels.includes(panel)) ?? homeOf(panel);
    next[home] = { ...next[home], panels: [...next[home].panels, panel] };
  }
  // Where the saved layout doesn't say, the default's front tab leads.
  for (const id of AREAS) {
    const { panels, active } = next[id];
    const front = fallback[id].active && panels.includes(fallback[id].active) ? fallback[id].active : panels[0];
    next[id] = { ...next[id], active: active ?? front };
  }
  return next;
}

/**
 * What to keep after the person changes a project's layout from `before` to
 * `next`: the change, with the other types' panels where they were, so a
 * canvas's arrangement doesn't move a game's panels. An area whose front tab
 * didn't change keeps the saved one, which may be another type's.
 */
export function mergeLayout(saved: SavedLayout | undefined, before: Layout, next: Layout, offered: readonly PanelId[]): SavedLayout {
  const layout = { ...next };
  if (saved) {
    const mine = (panel: string) => offered.includes(panel as PanelId);
    for (const id of AREAS) {
      // The saved order, with this project's panels replaced by the new ones in turn.
      const queue = [...next[id].panels];
      const panels: string[] = [];
      for (const panel of saved.layout[id].panels) {
        if (!mine(panel)) panels.push(panel);
        else if (queue.length) panels.push(queue.shift()!);
      }
      panels.push(...queue);
      const kept = saved.layout[id].active;
      const active = next[id].active === before[id].active && kept && panels.includes(kept) ? kept : next[id].active ?? panels[0];
      layout[id] = { ...next[id], panels, active };
    }
  }
  return { layout, known: [...new Set([...(saved?.known ?? []), ...offered])] };
}
