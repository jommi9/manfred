import type { GameTuningState } from "../shared/game-tuning.js";
import { HOOK_FILES_MAX } from "../shared/plugin-hooks.js";
import { isAgentRuntimeId } from "../shared/agent-runtimes.js";
import { PROJECT_PLUGINS_DIRECTORY } from "../shared/project-layout.js";
import {
  Play,
  Pencil,
  Plug,
  Widget,
  ArrowLeft,
  Download,
  FolderOpen,
  Spinner,
  ChatSquare,
  Code,
  FileDocument,
  GalleryWide,
  Gamepad2,
  Headphones,
  Layers3,
  LayoutGrid,
  Settings,
  RefreshCw,
  Share2,
  Upload,
  TriangleAlert,
  Package,
  WindowFrame,
  UsersGroupRounded,
} from "./icons.js";
import { createPortal } from "react-dom";
import { observeWorkspaceVersion, workspaceVersion } from "./workspace-version.js";
import {
  useEffect,
  useCallback,
  useMemo,
  useReducer,
  useRef,
  useState,
  lazy,
  Suspense,
  type ReactNode,
} from "react";
import { previewElementContext } from "../shared/preview-element-context.js";
import { isProgressLink } from "../shared/extension-host-protocol.js";
import { publicationOf } from "../shared/publish-v1.js";
import type { PlaytestNote, CheckpointChangeItem, ConversationCapabilities, ConversationDetail, ConversationSummary, PluginMention, PromptAttachment, PromptContext, PromptImage, PromptMode, PromptReference, RuntimeEvent, RuntimeEventData, ThreadItem } from "../shared/contracts.js";
import { MAX_NOTE_PICTURES, playtestNotesPrompt } from "./playtest-notes-panel.js";
import { isWebRuntimeProjectType, supportsWebPreview } from "../shared/project-runtime.js";
import {
  ApiError,
  acquirePreview,
  buildWebGame,
  exportProject,
  renameProject,
  releasePreview,
  stopPreview,
  createConversation,
  getConversation,
  getConversationCapabilities,
  turnOnProjectPlugin,
  setProjectPlugin,
  getCheckpointChanges,
  getCheckpointFile,
  getProject,
  getUnfinishedChanges,
  getUnfinishedRestore,
  listConversations,
  publishProject,
  renameConversation,
  archiveConversation,
  unarchiveConversation,
  reapplyCheckpoint,
  restoreUnfinished,
  sendPrompt,
  startPreview,
  subscribeToProject,
  undoCheckpoint,
  waitForRuntime,
  createPluginFolder,
  deletePluginFile,
  getPluginPageValue,
  listPluginFiles,
  getPluginHistory,
  getPluginUsage,
  listPluginModels,
  completePluginModel,
  listPluginGenerationModels,
  generatePluginMedia,
  runPluginAssistant,
  getPluginAssistantHistory,
  clearPluginAssistant,
  addPluginLibraryAsset,
  movePluginFile,
  readPluginFile,
  writePluginFile,
  setPluginPageValue,
  runPluginCommand,
  pluginNetFetch,
  reportPluginPanelError,
  reportProjectPluginError,
  undoProjectPluginChange,
  type PluginPanel,
  makeProjectPluginShared,
  answerDraftCapture,
  answerPluginPanelCapture,
  answerPluginPageTool,
  runDraftPageCommand,
  fetchPlaytestNoteImage,
  listPlaytestNotes,
  takePlaytestNoteForChat,
} from "./api.js";
import { PluginLogDialog } from "./plugin-log.js";
import { ProjectPluginsSheet } from "./project-plugins-sheet.js";
import { NewProjectPanelDialog } from "./new-project-panel.js";
import { ProjectSettings, type ProjectSettingsSlot, type ProjectSettingsTab } from "./project-settings.js";
import { AgentTimeline } from "./agent-timeline.js";
import type { TurnChangesControls } from "./turn-changes.js";
import { CodingWorkspace, WorkspaceCodeView } from "./coding-workspace.js";
import type { ComposerDraft } from "./composer.js";
import { ChatPane } from "./chat-pane.js";
import { useConversationAttentionLookup } from "./project-attention.js";
import { conversationTitle } from "./conversation-menu.js";
import { useProjectRunningConversations } from "./use-project-activity.js";
import { FloatingChat } from "./floating-chat.js";
import { composerDrafts } from "./composer-drafts.js";
import { appendAttachments, attachmentFiles, imageAttachment } from "./composer-attachments.js";
import { canvasDocumentPath } from "../shared/canvas-document.js";
import { notifyPromptSent, useNotificationView } from "./agent-notifications.js";
import { initialRendererState, rendererReducer } from "./state.js";
import { useAuth } from "./auth.js";
import { forgetPendingPublish, rememberPendingPublish, takePendingPublish } from "./pending-publish.js";
import type { PluginUiConfirm } from "../shared/plugin-ui-protocol.js";
import type { PublishDetails } from "./publish-dialog.js";
import { useRuntimeConnection } from "./runtime-connection.js";
import { ErrorBoundary } from "./error-boundary.js";
import { createPanelNodes, PanelLayout, PanelMount, showPanel, visiblePanels, areaOf, type AreaId, type Layout, type PanelDef, type PanelNodes } from "./panel-layout.js";
import { PanelTool, PanelTools } from "./panel-tools.js";
import { chatPanelId, collapseChatLayout, conversationIdOfPanel, expandChatLayout, fitLayout, gamePanelAddable, homeOf, isChatPanel, lastOpenChat, panelTitle, loadingLayout, mergeLayout, openingLayout, panelsOf, presetLayout, presetsFor, readProjectChatTabs, saveLayout, saveProjectChatTabs, type OnRequestPanels, type PanelHomes, type PanelId, type ProjectChatTabsState, type SavedLayout, type WorkspacePanel } from "./workspace-layout.js";
import { announceProjectPluginsChanged, commandPrompt, commandsForSlot, pageCommand, type PluginCommandTarget, pluginPanelId, PluginPanelToolbar, PluginSlotsContext, slashCommands, useProjectPluginContributions } from "./project-plugin-contributions.js";
import { currentTheme, PluginFrame, PLUGIN_TOAST_LIMIT, PLUGIN_TOAST_WINDOW_MS, rateLimit, type CommandProgress, type PageToolHost, type PluginToolbarRun } from "./plugin-frame.js";
import { draftSetupId, PANEL_SCREENSHOT_CAPTURE_MS, type PanelCapture } from "../shared/plugin-setup.js";
import { blobBase64, captureElement, nextPaint } from "./page-capture.js";

import { pluginHash } from "./routes.js";
import type { ProjectPluginCommand } from "../shared/plugins.js";
import type { CodingView } from "./coding-workspace.js";
import { ProjectRail, type RailConversations } from "./app-sidebar.js";
import { refreshSidebarProject } from "./sidebar-projects.js";
import { projectCoverChanged } from "./use-project-image-preview.js";
import { desktopSave } from "./desktop-save.js";
import { ProjectFrame, ProjectTop, publishAction } from "./project-frame.js";
import { Button, Dialog, DropdownMenu, Empty, IconButton, Loading, useToast, type Command, type MenuEntry } from "./ui/index.js";
import { openPluginWorkspace } from "./plugin-builder-navigation.js";
import { leave, useLeaveGuard } from "./app-navigation.js";
import { useCommands } from "./command-menu.js";
import type { IconComponent } from "./icons.js";
import { BrowserPanel, type BrowserOpenRequest } from "./browser-panel.js";
import { SoundLibraryPanel } from "./sound-library-panel.js";
import type { AppNavigationTarget } from "./routes.js";
import { language, t } from "./i18n.js";

/** How long a plugin panel gets to draw after it is shown, before an agent's capture of it. */
const PANEL_CAPTURE_SETTLE_MS = 600;
/** The widest a capture of a plugin panel is, in pixels. */
const PANEL_CAPTURE_MAX_WIDTH = 1600;
/** How long before the daemon stops waiting a capture answers anyway, with why it has no image. */
const PANEL_CAPTURE_ANSWER_MARGIN_MS = 1500;
/** How long a window reads its panels again for one an agent names that it doesn't list. */
const PANEL_CAPTURE_LIST_MS = 3_000;

/** `get`'s value once it has one, checked every 100 ms until `deadline` (epoch milliseconds). */
async function waitFor<T>(get: () => T | undefined, deadline: number): Promise<T | undefined> {
  for (;;) {
    const value = get();
    if (value !== undefined || Date.now() >= deadline) return value;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

interface ProjectShellProps {
  projectId: string;
  conversationId?: string;
  view?: "design";
  onViewChange?: (view: "design" | "workspace", options?: { replace?: boolean }) => void;
  initialPrompt?: { generation: number; prompt: string; mentions: PluginMention[]; images: PromptImage[]; mode: PromptMode; attachments?: PromptAttachment[] };
  initialDraft?: ComposerDraft;
  onInitialPromptHandled?: () => void;
  onInitialDraftHandled?: () => void;
  onOpenConversation: (conversationId: string, replace?: boolean) => void;
  /** Where the rail goes: Home, the other pages and settings. */
  onNavigate: (page: AppNavigationTarget) => void;
  onHome: () => void;
  homeLabel?: string;
  /** A plugin workspace's own rail, top bar and Overview, around the project's chat and files. */
  workspace?: ProjectWorkspace;
}

/** What a workspace that isn't a game puts around the project's chat. */
export interface ProjectWorkspace {
  /** Given the open project's conversations, for its item's hover list. */
  rail: (conversations: RailConversations) => ReactNode;
  placeholder: string;
  /** The top bar and the `plugin` panel, rendered into the nodes given. */
  render: (view: ProjectWorkspaceView) => ReactNode;
}

export interface ProjectWorkspaceView {
  /** Whether the project's agent is working. */
  busy: boolean;
  /** Changes whenever the workspace's files may have changed. */
  revision: number;
  /** Puts a prompt in the chat's box. */
  ask: (text: string) => void;
  openFile: (path: string) => void;
  top: HTMLElement;
  panel: PanelNodes;
}

const CanvasWorkspace = lazy(() => import("./canvas-workspace.js").then((module) => ({ default: module.CanvasWorkspace })));
const PANEL_ICONS: Record<WorkspacePanel, IconComponent> = {
  chat: ChatSquare,
  game: Gamepad2,
  design: FileDocument,
  code: Code,
  assets: Layers3,
  sounds: Headphones,
  canvas: GalleryWide,
  plugin: Package,
  browser: WindowFrame,
};
const EMPTY_CAPABILITIES: ConversationCapabilities = { plugins: [], skills: [] };
/** How many of those files are named before they are only counted. */
const NAMED_UNFINISHED_FILES = 10;

const MAX_PREVIEW_PICKS = 6;
/** A message carries at most 12 contexts; plugin panels' take what is left, this many at most. */
const MAX_PROMPT_CONTEXTS = 12;
const MAX_PANEL_CONTEXTS = 3;
/** How long a panel's page has to load for a call to one of its tools, once a window has taken it. */
const PAGE_TOOL_LOAD_MS = 20_000;
/** The most JSON a page tool may answer with, within what the daemon takes. */
const PAGE_TOOL_RESULT_MAX_CHARS = 1_000_000;

/** A panel context's label, `Panel: label`, within the 200 characters a context's label may have; the panel's title gives way. */
export function panelContextLabel(title: string, label: string): string {
  const room = 200 - label.length - 2;
  return `${room >= title.length ? title : `${title.slice(0, Math.max(1, room - 1))}…`}: ${label}`.slice(0, 200);
}

/** How often streamed text renders: often enough to read as it arrives, far less than once a token. */
const TEXT_INTERVAL_MS = 50;

export function ProjectShell({
  projectId,
  conversationId,
  view,
  onViewChange,
  initialPrompt,
  initialDraft,
  onInitialPromptHandled,
  onInitialDraftHandled,
  onOpenConversation,
  onNavigate,
  onHome,
  homeLabel = t("navigation.backTo", { page: t("sidebar.projects") }),
  workspace,
}: ProjectShellProps) {
  const auth = useAuth();
  const runtime = useRuntimeConnection();
  const openedGeneration = useRef(runtime.generation);
  // The conversation the route opens now, for answers that arrive after the person moved on.
  const routeConversation = useRef(conversationId);
  routeConversation.current = conversationId;
  const previewPaused = runtime.generation !== openedGeneration.current || runtime.status !== "ready";
  const [state, dispatch] = useReducer(rendererReducer, initialRendererState);
  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
  const latestConversations = useRef(conversations);
  latestConversations.current = conversations;
  const [sendingInitialPrompt, setSendingInitialPrompt] = useState(false);
  /** Says why a new project's first message is back in the input box, until a message is sent. */
  const [initialPromptReturned, setInitialPromptReturned] = useState<string>();
  const [creatingConversation, setCreatingConversation] = useState(false);
  const [chatTabsState, setChatTabsState] = useState<ProjectChatTabsState>(() => readProjectChatTabs(projectId) ?? { tabs: [] });
  const latestChatTabs = useRef(chatTabsState);
  latestChatTabs.current = chatTabsState;
  useEffect(() => {
    const next = readProjectChatTabs(projectId) ?? { tabs: [] };
    latestChatTabs.current = next;
    setChatTabsState(next);
  }, [projectId]);
  const updateChatTabs = useCallback((updater: ProjectChatTabsState | ((current: ProjectChatTabsState) => ProjectChatTabsState)) => {
    setChatTabsState((current) => {
      const next = typeof updater === "function" ? updater(current) : updater;
      latestChatTabs.current = next;
      saveProjectChatTabs(projectId, next);
      return next;
    });
  }, [projectId]);
  const openConversationsRef = useRef(state.openConversations);
  openConversationsRef.current = state.openConversations;
  const loadingTabsRef = useRef(new Set<string>());
  const focusedConversationRef = useRef(state.conversation?.id);
  focusedConversationRef.current = state.conversation?.id;
  const focusedTabId = state.conversation?.id;
  useEffect(() => {
    if (!focusedTabId || chatTabsState.focused === focusedTabId || !chatTabsState.tabs.some((tab) => tab.conversationId === focusedTabId)) return;
    updateChatTabs((prev) => ({ ...prev, focused: focusedTabId }));
  }, [focusedTabId, chatTabsState, updateChatTabs]);
  // The workspace's panels, in the one layout every project shares (see
  // workspace-layout.ts). Each panel's view renders into nodes of its own,
  // which the panel shows.
  // Bumped when the project's plugins change, so the chat offers their skills
  // and commands, and their panels come and go.
  const [capabilitiesRevision, setCapabilitiesRevision] = useState(0);
  const [workspaceRevision, setWorkspaceRevision] = useState(0);
  // Plugins' panels follow the type's own, in the areas they name; the
  // project's own plugins are files, so they're read again when files change.
  const plugins = useProjectPluginContributions(state.project, capabilitiesRevision, workspaceRevision);
  useEffect(() => { if (capabilitiesRevision) announceProjectPluginsChanged(); }, [capabilitiesRevision]);
  const pluginPanels = new Map(plugins.panels.map((panel) => [pluginPanelId(panel), panel]));
  const homes: PanelHomes = Object.fromEntries(plugins.panels.map((panel) => [pluginPanelId(panel), panel.area]));
  const onRequest: OnRequestPanels = new Set(plugins.panels.filter((panel) => panel.opens === "onRequest").map(pluginPanelId));
  // A General project without Web preview leaves the Game panel out until the
  // person adds it, here and only for this project.
  const [gameAddedTo, setGameAddedTo] = useState<string>();
  const gameAddable = !!state.project && gamePanelAddable(state.project);
  const offered: PanelId[] = state.project ? [...panelsOf(state.project, gameAddedTo === state.project.id), ...pluginPanels.keys()] : [];
  /** What the panel menu lists: what the project offers, and the Game panel it can add. */
  const listed: PanelId[] = state.project ? [...panelsOf(state.project, gameAddable), ...pluginPanels.keys()] : [];
  const [saved, setSaved] = useState<SavedLayout | undefined>();
  const opening = useMemo(() => state.project ? openingLayout(offered, homes, onRequest) : undefined, [!!state.project]);
  const current = saved ?? opening;
  const layout = state.project && current ? fitLayout(current, offered, presetLayout("default", offered, homes, onRequest), onRequest) : undefined;
  const expandedLayout = layout && chatTabsState.tabs.length
    ? expandChatLayout(layout, chatTabsState.tabs, chatTabsState.activeByArea, state.conversation?.id)
    : layout;
  const knownPanelIds = new Set<string>([
    ...offered,
    ...chatTabsState.tabs.map((tab) => chatPanelId(tab.conversationId)),
  ]);
  const visible = expandedLayout ? visiblePanels(expandedLayout, knownPanelIds) : [];
  const chatShown = !expandedLayout || visible.some((id) => isChatPanel(id));
  const [nodes] = useState(() => Object.fromEntries(Object.keys(PANEL_ICONS).map((id) => [id, createPanelNodes()])) as Record<WorkspacePanel, PanelNodes>);
  const chatNodes = useRef(new Map<string, PanelNodes>()).current;
  const getChatNodes = (id: string): PanelNodes => {
    let entry = chatNodes.get(id);
    if (!entry) {
      entry = createPanelNodes();
      chatNodes.set(id, entry);
    }
    return entry;
  };
  // Each chat pane's composer and waiting cards render into its own node, made
  // once and kept, which moves between the pane and the floating bar.
  const chatInputNodes = useRef(new Map<string, HTMLDivElement>()).current;
  const getChatInputNode = (key: string): HTMLDivElement => {
    let node = chatInputNodes.get(key);
    if (!node) {
      node = document.createElement("div");
      node.className = "chat-input";
      chatInputNodes.set(key, node);
    }
    return node;
  };
  // A plugin page gets its nodes once its panel is first placed, and keeps
  // them, so moving or closing the panel never reloads the page.
  const pluginNodes = useRef(new Map<PanelId, PanelNodes>()).current;
  // How to call each connected plugin page's tools, and the calls running, by request.
  const pageToolHosts = useRef(new Map<PanelId, PageToolHost>()).current;
  const pageToolCalls = useRef(new Map<string, AbortController>()).current;
  /** Panel captures this window took for agents, by request, so one an agent gave up on stops. */
  const panelCaptures = useRef(new Map<string, AbortController>()).current;
  // What each plugin page says the person is looking at, and what the person removed from the composer.
  const [panelContexts, setPanelContexts] = useState<ReadonlyMap<PanelId, { label: string; text: string }>>(() => new Map());
  const [dismissedPanelContexts, setDismissedPanelContexts] = useState<ReadonlySet<string>>(() => new Set());
  // The latest state each plugin panel was opened with, a new object each time, which its page hears once.
  const [panelOpens, setPanelOpens] = useState<Readonly<Partial<Record<PanelId, { state: unknown }>>>>({});
  for (const id of pluginPanels.keys())
    if (layout && areaOf(layout, id) && !pluginNodes.has(id)) pluginNodes.set(id, createPanelNodes());
  // The browser starts its tabs once the person first opens it in a project, and keeps them until the project closes.
  const [browserOpenedIn, setBrowserOpenedIn] = useState<string>();
  const [browserOpenRequests, setBrowserOpenRequests] = useState<Array<BrowserOpenRequest & { projectId: string }>>([]);
  const browserPlaced = !!layout && !!areaOf(layout, "browser");
  useEffect(() => { if (browserPlaced && state.project) setBrowserOpenedIn(state.project.id); }, [browserPlaced, state.project?.id]);
  useEffect(() => window.ohMyGameDesktop?.browser?.onCommand((id, command) => {
    if (command === "reveal" && id === state.project?.id) revealPanel("browser");
  }), [state.project?.id]);
  const latestLayout = useRef({ current, offered, layout, homes });
  latestLayout.current = { current, offered, layout, homes };
  function changeLayout(next: Layout): void {
    const { current, offered, layout } = latestLayout.current;
    if (!offered.length || !layout) return;
    const value = mergeLayout(current, layout, next, offered);
    latestLayout.current = { ...latestLayout.current, current: value, layout: next };
    setSaved(value);
    saveLayout(value);
  }
  /** Shows a plugin's panel; with `state`, its page hears it was opened with that. */
  function openPluginPanel(plugin: string, panel: string, state?: unknown): void {
    const id = pluginPanelId({ plugin, id: panel });
    if (state !== undefined) setPanelOpens((opens) => ({ ...opens, [id]: { state } }));
    revealPanel(id);
  }
  /** Brings a panel forward, opening it where it belongs if it was closed. */
  function revealPanel(id: PanelId): void {
    const { layout, offered, homes } = latestLayout.current;
    if (isChatPanel(id)) {
      const targetConv = conversationIdOfPanel(id) ?? focusedConversationRef.current;
      if (targetConv) {
        const tabs = latestChatTabs.current;
        const existing = tabs.tabs.find((tab) => tab.conversationId === targetConv);
        const baseChatArea = (layout && areaOf(layout, "chat")) ?? "left";
        const targetArea = existing?.area ?? baseChatArea;
        if (!existing) {
          updateChatTabs((prev) => ({
            tabs: [...prev.tabs, { conversationId: targetConv }],
            activeByArea: { ...prev.activeByArea, [targetArea]: targetConv },
          }));
        } else {
          updateChatTabs((prev) => ({
            ...prev,
            activeByArea: { ...prev.activeByArea, [targetArea]: targetConv },
          }));
        }
        if (layout && offered.includes("chat")) {
          if (!areaOf(layout, "chat")) changeLayout(showPanel(layout, "chat", "left"));
          else if (targetArea === baseChatArea) changeLayout(showPanel(layout, "chat", targetArea));
        }
        dispatch({ type: "conversation-tab-focused", conversationId: targetConv });
        return;
      }
      if (layout && offered.includes("chat")) changeLayout(showPanel(layout, "chat", "left"));
      return;
    }
    if (layout && offered.includes(id)) {
      const nextBase = showPanel(layout, id, homeOf(id, homes));
      const targetArea = areaOf(nextBase, id);
      if (targetArea && latestChatTabs.current.activeByArea?.[targetArea]) {
        updateChatTabs((prev) => {
          if (!prev.activeByArea?.[targetArea]) return prev;
          const activeByArea = { ...prev.activeByArea };
          delete activeByArea[targetArea];
          return { ...prev, activeByArea };
        });
      }
      changeLayout(nextBase);
    }
    // The Game panel joins once added, then shows on the next render.
    else if (id === "game" && gameAddable && state.project) setGameAddedTo(state.project.id);
  }
  const browserProjectId = window.ohMyGameDesktop?.browser ? state.project?.id : undefined;
  const openInBrowserPanel = useCallback((url: string): void => {
    if (!browserProjectId) return;
    setBrowserOpenRequests((requests) => [...requests, { projectId: browserProjectId, url }]);
    revealPanel("browser");
  }, [browserProjectId]);
  useEffect(() => { if (gameAddedTo && gameAddedTo === state.project?.id) revealPanel("game"); }, [gameAddedTo]);
  /** The + menu lists the Game panel a project can add; picking it adds it first. */
  function changeLayoutOrAddGame(next: Layout): void {
    if (gameAddable && !latestLayout.current.offered.includes("game") && areaOf(next, "game")) {
      revealPanel("game");
      return;
    }
    const previousBase = latestLayout.current.layout;
    const previousChatArea = (previousBase && areaOf(previousBase, "chat")) ?? "left";
    // The shared layout can hide Chat while this project has tabs open: they stay
    // open through other changes, and opening one of them brings them all back.
    if (previousBase && !areaOf(previousBase, "chat") && latestChatTabs.current.tabs.length) {
      const { base, chatTabs: [opened] } = collapseChatLayout(next);
      const area = areaOf(base, "chat");
      if (opened && area) {
        const { conversationId } = opened;
        updateChatTabs((prev) => ({
          ...prev,
          tabs: prev.tabs.map((tab) => tab.conversationId === conversationId ? { conversationId } : tab),
          activeByArea: { ...prev.activeByArea, [area]: conversationId },
        }));
      }
      changeLayout(base);
      return;
    }
    // Re-adding "chat" from the + menu after closing all chat tabs restores the focused conversation.
    const addedChatArea = areaOf(next, "chat");
    let normalized = next;
    if (addedChatArea && !latestChatTabs.current.tabs.length && focusedConversationRef.current) {
      const convId = focusedConversationRef.current;
      const pid = chatPanelId(convId);
      normalized = {
        ...next,
        [addedChatArea]: {
          ...next[addedChatArea],
          panels: next[addedChatArea].panels.map((p) => p === "chat" ? pid : p),
          active: next[addedChatArea].active === "chat" ? pid : next[addedChatArea].active,
        },
      };
    }
    const { base, chatTabs, activeByArea } = collapseChatLayout(normalized, previousChatArea);
    const prevIds = new Set(latestChatTabs.current.tabs.map((tab) => tab.conversationId));
    const nextIds = new Set(chatTabs.map((tab) => tab.conversationId));
    const removed = [...prevIds].filter((id) => !nextIds.has(id));
    if (chatTabs.length > 0) {
      updateChatTabs({ tabs: chatTabs, activeByArea });
      const currentFocused = focusedConversationRef.current;
      const nextFocused = currentFocused && nextIds.has(currentFocused)
        ? currentFocused
        : activeByArea[previousChatArea] ?? Object.values(activeByArea)[0] ?? chatTabs[0]?.conversationId;
      for (const id of removed) {
        dispatch({ type: "conversation-tab-closed", conversationId: id, nextConversationId: nextFocused });
      }
      if (nextFocused && nextFocused !== currentFocused) {
        dispatch({ type: "conversation-tab-focused", conversationId: nextFocused });
        onOpenConversation(nextFocused, true);
      }
    } else if (prevIds.size > 0) {
      // All chat tabs closed — keep the focused conversation loaded for FloatingChat.
      updateChatTabs({ tabs: [] });
      for (const id of removed) {
        if (id !== focusedConversationRef.current) {
          dispatch({ type: "conversation-tab-closed", conversationId: id });
        }
      }
    }
    changeLayout(base);
  }
  const focusChatTab = useCallback((panelId: string) => {
    const convId = conversationIdOfPanel(panelId);
    if (!convId) return;
    const area = expandedLayout ? areaOf(expandedLayout, panelId) : undefined;
    if (area) {
      updateChatTabs((prev) => prev.activeByArea?.[area] === convId ? prev : {
        ...prev,
        activeByArea: { ...prev.activeByArea, [area]: convId },
      });
    }
    if (convId !== focusedConversationRef.current) {
      dispatch({ type: "conversation-tab-focused", conversationId: convId });
      onOpenConversation(convId, true);
    }
  }, [expandedLayout, onOpenConversation, updateChatTabs]);
  /** A panel's name and icon; a plugin's panel shows its title with the plugin icon. */
  function panelInfo(id: PanelId): { title: string; icon: IconComponent; source?: string } {
    const plugin = pluginPanels.get(id);
    if (plugin?.draft) return { title: t("pluginBuilder.previewPanel", { title: plugin.title }), icon: Plug };
    if (plugin) return { title: plugin.title, icon: Plug, source: plugin.plugin };
    return { title: panelTitle(id as WorkspacePanel), icon: PANEL_ICONS[id as WorkspacePanel] };
  }
  const [publishing, setPublishing] = useState(false);
  const [publishDialog, setPublishDialog] = useState<{ projectId: string; status: "open" | "success" }>();
  const [gameTuning, setGameTuning] = useState<GameTuningState>();
  const savedTuning = useRef<string | undefined>(undefined);
  const [workspaceEpoch, setWorkspaceEpoch] = useState(() => workspaceVersion(projectId));
  const [restoring, setRestoring] = useState(false);
  /** Set while a restore or an undo that was cut off has not been taken back, unless the user put the offer aside. */
  const [unfinishedRestore, setUnfinishedRestore] = useState(false);
  const [openFileRequest, setOpenFileRequest] = useState<{ path: string; id: number }>();
  const [capabilities, setCapabilities] = useState<ConversationCapabilities>(EMPTY_CAPABILITIES);
  const saveDesign = useRef<(() => Promise<void>) | undefined>(undefined);
  const registerDesignSave = useCallback((save: (() => Promise<void>) | undefined) => { saveDesign.current = save; }, []);
  const [designContext, setDesignContext] = useState<PromptContext>();
  const [dismissedDesign, setDismissedDesign] = useState<string>();
  // Elements picked in the game preview, and the preview page picking one now.
  const [previewPicks, setPreviewPicks] = useState<Array<{ key: string; context: PromptContext }>>([]);
  const [pickingClient, setPickingClient] = useState<string>();
  const pickingRef = useRef(pickingClient);
  pickingRef.current = pickingClient;
  // The preview page whose game is frozen for drawing on.
  const [sketchingClient, setSketchingClient] = useState<string>();
  const sketchingRef = useRef(sketchingClient);
  sketchingRef.current = sketchingClient;
  const [notesRevision, setNotesRevision] = useState(0);
  const [agentPanelsRevision, setAgentPanelsRevision] = useState(0);
  const [agentPanelMessage, setAgentPanelMessage] = useState<{ panelId: string; payload: unknown; seq: number }>();
  const [pluginsOpen, setPluginsOpen] = useState(false);
  const [newPanelOpen, setNewPanelOpen] = useState(false);
  // A panel made from the project menu or its Plugins sheet, shown once its plugin has loaded.
  const [madePanel, setMadePanel] = useState<{ projectId: string; panel: PanelId }>();
  const [playSlot, setPlaySlot] = useState<HTMLSpanElement | null>(null);
  // The project's settings, on this tab while they are open. A game shows its own tab through the slot.
  const [settingsTab, setSettingsTab] = useState<ProjectSettingsTab>();
  const [settingsNode, setSettingsNode] = useState<HTMLDivElement | null>(null);
  const [settingsBusy, setSettingsBusy] = useState(false);
  const closeSettings = useCallback(() => { setSettingsTab(undefined); setSettingsBusy(false); }, []);
  const settingsSlot = useMemo<ProjectSettingsSlot | undefined>(() => settingsNode ? { node: settingsNode, onBusyChange: setSettingsBusy, onClose: closeSettings } : undefined, [settingsNode, closeSettings]);
  /** A plugin command's link, shown with its host before it opens. */
  /** A link a plugin command offers, opened only once the person sees its host; `message` is the plugin's. */
  const [pluginLink, setPluginLink] = useState<{ url: URL; message?: string }>();
  const [pluginProgress, setPluginProgress] = useState<CommandProgress>();
  /** The latest files the daemon saw change, for pages that read the project's files. */
  const [pluginFileChange, setPluginFileChange] = useState<{ paths: string[]; truncated?: boolean }>();
  /** Changes that arrived since pages last heard: several can come before one render. */
  const pendingFileChange = useRef<{ paths: string[]; truncated?: boolean }>(undefined);
  useEffect(() => { pendingFileChange.current = undefined; }, [pluginFileChange]);
  /** Each plugin's hooks show at most as many notices as its pages may show toasts. */
  const noticeLimits = useRef(new Map<string, () => boolean>());
  const [pluginToolbarRuns] = useState(() => new Set<(run: PluginToolbarRun) => void>());
  const onPluginToolbarRun = useCallback((listener: (run: PluginToolbarRun) => void) => {
    pluginToolbarRuns.add(listener);
    return () => { pluginToolbarRuns.delete(listener); };
  }, [pluginToolbarRuns]);
  /** The question a plugin's page is asking, in a dialog the app draws. */
  const [pluginConfirm, setPluginConfirm] = useState<{ panel: PanelId; plugin: string; request: PluginUiConfirm; answer: (yes: boolean) => void }>();
  // The plugin whose log is open, from an error it caused.
  const [pluginLog, setPluginLog] = useState<string>();
  // A panel's uncaught errors go to its log; the first one each session says so.
  const pluginErrorsShown = useRef(new Set<string>());
  const pluginConfirmOpen = useRef(false);
  // A question from a panel that's gone has nobody to answer to.
  useEffect(() => {
    if (pluginConfirm && !pluginPanels.has(pluginConfirm.panel)) answerPluginConfirm(false);
  }, [pluginConfirm, plugins.panels]);
  const toast = useToast();
  const { running: runningFromStream, stalled: stalledConversations } = useProjectRunningConversations(projectId, runtime.status === "ready");
  const attentionLookup = useConversationAttentionLookup(projectId);
  const initialPromptAttempted = useRef(false);
  const unsubscribeEvents = useRef<(() => void) | undefined>(undefined);
  const [workspaceTop, setWorkspaceTop] = useState<HTMLElement | null>(null);

  // Games put their canvas beside their other panels. Their route's design
  // view is the canvas, which it brings forward, and the route follows it.
  // An asset canvas is the canvas, with its files in a Code panel beside it.
  const canvasOnly = state.project?.type === "asset-canvas";
  // A plugin workspace has its files in a Code panel beside its Overview.
  const codeBeside = canvasOnly || state.project?.type === "plugin";
  // The canvas saves its edits after a pause, so showing an asset canvas's
  // Code saves them first and then reads the files again.
  const canvasCode = canvasOnly && visible.includes("code");
  const [canvasCodeRevision, setCanvasCodeRevision] = useState(0);
  useEffect(() => {
    if (!canvasCode) return;
    let disposed = false;
    void (saveDesign.current?.() ?? Promise.resolve()).catch(() => {})
      .then(() => { if (!disposed) setCanvasCodeRevision((value) => value + 1); });
    return () => { disposed = true; };
  }, [canvasCode]);
  const coding = offered.includes("code") && !codeBeside;
  const panelled = offered.includes("code") && !codeBeside;
  const designShown = visible.includes("canvas");
  useEffect(() => { if (view === "design" && panelled) revealPanel("canvas"); }, [view, panelled]);
  useEffect(() => {
    if (layout && panelled && designShown !== (view === "design")) onViewChange?.(designShown ? "design" : "workspace", { replace: true });
  }, [designShown, panelled]);

  useEffect(() => {
    const current = state.conversation;
    if (!current || state.connection !== "open") {
      setCapabilities(EMPTY_CAPABILITIES);
      return;
    }
    let disposed = false;
    void getConversationCapabilities(projectId, current.id).then((next) => {
      if (!disposed) setCapabilities(next);
    }).catch(() => {
      if (!disposed) setCapabilities(EMPTY_CAPABILITIES);
    });
    return () => { disposed = true; };
  }, [projectId, state.conversation?.id, state.connection, capabilitiesRevision]);

  // A plugin mentioned while it is off here is turned on first; mentioning it is turning it on, which allows it.
  async function turnOnMentionedPlugin(plugin: ConversationCapabilities["plugins"][number]): Promise<boolean> {
    if (agentBusy) throw new Error(t("projectPlugins.busy"));
    const blocked = await turnOnProjectPlugin(projectId, plugin.id);
    if (blocked) throw new Error(blocked === "not-offered" ? t("pluginStore.doesNotSuitProject") : t(`projectPlugins.status.${blocked}`));
    setCapabilitiesRevision((value) => value + 1);
    return true;
  }

  function subscribe(detail: ConversationDetail): void {
    unsubscribeEvents.current?.();
    let disposed = false;
    setGameTuning(undefined);
    // Streamed text arrives a token per event, and applying one renders the
    // whole project, about 10 ms with its panels open. Text waits to go in
    // together, at most every TEXT_INTERVAL_MS and on a frame; any other event
    // applies it first, so events still apply in order.
    let text: RuntimeEvent[] = [];
    let frame = 0;
    let applied = -Infinity;
    const applyText = () => {
      cancelAnimationFrame(frame);
      frame = 0;
      if (!text.length) return;
      applied = performance.now();
      const pending = text;
      text = [];
      for (const event of pending) dispatch({ type: "runtime-event", event });
    };
    const awaitTextFrame = (now: number) => {
      if (now - applied < TEXT_INTERVAL_MS) frame = requestAnimationFrame(awaitTextFrame);
      else applyText();
    };
    const dropText = () => { cancelAnimationFrame(frame); frame = 0; text = []; };
    const selectedConversationId = detail.conversation.id;
    const unsubscribe = subscribeToProject(projectId, detail, {
      onEvent: (event) => {
        if (event.type === "item.agentMessage.delta" || event.type === "item.reasoning.textDelta") {
          text.push(event);
          frame ||= requestAnimationFrame(awaitTextFrame);
          return;
        }
        applyText();
        dispatch({ type: "runtime-event", event });
        if (event.type === "project.plugins.changed") setCapabilitiesRevision((value) => value + 1);
        if (event.type === "project.files.changed") {
          pendingFileChange.current = mergeFileChanges(pendingFileChange.current, event.data);
          setPluginFileChange(pendingFileChange.current);
        }
        if (event.type === "plugin.notice") {
          const limits = noticeLimits.current;
          if (!limits.has(event.data.plugin)) limits.set(event.data.plugin, rateLimit(PLUGIN_TOAST_LIMIT, PLUGIN_TOAST_WINDOW_MS));
          // Under the plugin's id, as its pages' toasts are.
          if (limits.get(event.data.plugin)!()) toast({ title: event.data.plugin, description: event.data.message, ...(event.data.tone === "danger" ? { tone: "danger" } : {}) });
        }
        if (event.type === "plugin.draft.capture") void draftCapture.current?.(event.data);
        if (event.type === "plugin.panel.capture") void panelCapture.current?.(event.data);
        if (event.type === "plugin.panel.capture.cancel") panelCaptures.get(event.data.request)?.abort();
        if (event.type === "plugin.page.tool") void pageToolCall.current?.(event.data);
        if (event.type === "plugin.page.tool.cancel") pageToolCalls.get(event.data.request)?.abort();
        // An installed plugin's native code showing one of its panels; one this project doesn't show is left alone.
        // Only while fresh: a window that reconnects later doesn't bring it forward again.
        if (event.type === "plugin.panel.open" && Date.now() <= event.data.expires) {
          const { plugin, panel, state: opened } = event.data;
          if (latestPanels.current.some((item) => !item.draft && item.plugin === plugin && item.id === panel)) openPluginPanel(plugin, panel, opened);
        }
        if (event.type === "plugin.command.progress") {
          setPluginProgress({ command: event.data.command, message: event.data.message });
          if (isProgressLink(event.data.url)) setPluginLink({ url: new URL(event.data.url), message: event.data.message });
        }
        if (event.type === "workspace.restored") {
          observeWorkspaceVersion(projectId, event.data.version);
          setWorkspaceEpoch(event.data.version);
          setWorkspaceRevision((value) => value + 1);
          void getProject(projectId).then((project) => {
            if (!disposed) dispatch({ type: "project-updated", project });
          }).catch(() => {});
          void getUnfinishedRestore(projectId).then((pending) => { if (!disposed) setUnfinishedRestore(pending); }).catch(() => {});
        }
        if (event.type === "agent.completed") setWorkspaceRevision((value) => value + 1);
        if (event.type === "preview.tuning") {
          setGameTuning(event.data);
          // Saved values are in a file, which the Code and Git views show.
          const saved = JSON.stringify([event.data.file, event.data.values]);
          if (savedTuning.current !== saved) setWorkspaceRevision((value) => value + 1);
          savedTuning.current = saved;
        }
        if (event.type === "preview.picked") {
          // Only the pick this window asked for; another window's goes to it.
          const asked = pickingRef.current === event.data.client;
          setPickingClient((current) => current === event.data.client ? undefined : current);
          const pick = event.data.pick;
          if (pick && asked) {
            const key = `preview:${pick.path}:${pick.selector}`;
            // A message carries at most 12 contexts, so the oldest picks give way.
            setPreviewPicks((current) => current.some((item) => item.key === key) ? current : [...current, { key, context: previewElementContext(pick) }].slice(-MAX_PREVIEW_PICKS));
            revealPanel("chat");
          }
        }
        if (event.type === "playtest-notes.changed") setNotesRevision((revision) => revision + 1);
        if (event.type === "project.cover.changed") projectCoverChanged(projectId);
        if (event.type === "agent-panels.changed") setAgentPanelsRevision((revision) => revision + 1);
        if (event.type === "preview.panelMessage") {
          setAgentPanelMessage((prev) => ({ panelId: event.data.panelId, payload: event.data.payload, seq: (prev?.seq ?? 0) + 1 }));
        }
        if (event.type === "preview.noted") {
          setNotesRevision((revision) => revision + 1);
          // Like a pick, only the note this window asked for, and only once: events are replayed.
          const asked = event.data.chat && sketchingRef.current === event.data.client;
          if (event.data.chat) setSketchingClient((current) => current === event.data.client ? undefined : current);
          const noteId = event.data.noteId;
          if (asked && noteId) {
            void takePlaytestNoteForChat(projectId, noteId).then(async (waiting) => {
              if (!waiting || disposed) return;
              const note = (await listPlaytestNotes(projectId)).find((entry) => entry.id === noteId);
              if (note && !disposed) await sendNotesToChatRef.current([note]);
            }).catch((error: unknown) => { if (!disposed) dispatch({ type: "notice", message: errorMessage(error) }); });
          }
        }
        // A restored conversation lost its later messages. Undo is marked by
        // the event; reloading its conversation could drop a newly started turn.
        if (event.type === "workspace.restored" && event.conversationId && (event.conversationId in openConversationsRef.current || event.conversationId === focusedConversationRef.current)) {
          const restoredId = event.conversationId;
          void getConversation(projectId, restoredId, true)
            .then((detail) => { if (!disposed) dispatch({ type: "conversation-tab-loaded", detail, focus: restoredId === focusedConversationRef.current }); })
            .catch(() => {});
        }
        if (event.type === "conversation.renamed") {
          setConversations((current) => current.map((conversation) =>
            conversation.id === event.data.conversation.id ? event.data.conversation : conversation));
        }
        if (
          event.type === "agent.started" || event.type === "agent.completed" ||
          event.type === "agent.cancelled" || event.type === "agent.error"
        ) {
          void listConversations(projectId).then(setConversations).catch(() => {});
        }
      },
      onOpen: () => dispatch({ type: "connection", status: "open" }),
      onError: () => dispatch({ type: "connection", status: "reconnecting" }),
      onReset: async () => {
        const focusedId = focusedConversationRef.current ?? selectedConversationId;
        const openIds = [...new Set([focusedId, ...latestChatTabs.current.tabs.map((tab) => tab.conversationId)])];
        const [project, ...details] = await Promise.all([
          getProject(projectId),
          ...openIds.map((id) => getConversation(projectId, id, true)),
        ]);
        const primary = details[0]!;
        if (disposed) return primary;
        // The reloaded conversations already hold the text still waiting.
        dropText();
        setWorkspaceEpoch(workspaceVersion(projectId));
        void getUnfinishedRestore(projectId).then((pending) => { if (!disposed) setUnfinishedRestore(pending); }).catch(() => {});
        dispatch({ type: "initialized", project, detail: primary });
        for (const extra of details.slice(1)) {
          dispatch({ type: "conversation-tab-loaded", detail: extra, focus: false });
        }
        setWorkspaceRevision((value) => value + 1);
        return primary;
      },
    });
    unsubscribeEvents.current = () => { disposed = true; dropText(); unsubscribe(); };
  }

  useEffect(() => {
    if (runtime.status !== "ready") {
      dispatch({ type: "connection", status: "reconnecting" });
      return;
    }
    let disposed = false;

    async function bootstrap() {
      try {
        await waitForRuntime();
        const [project, availableConversations] = await Promise.all([getProject(projectId), listConversations(projectId)]);
        if (disposed) return;
        setWorkspaceEpoch(workspaceVersion(projectId));
        void getUnfinishedRestore(projectId).then((pending) => { if (!disposed) setUnfinishedRestore(pending); }).catch((cause: unknown) => { if (!disposed) dispatch({ type: "notice", message: errorMessage(cause) }); });
        if (project.workspaceAvailable === false) {
          dispatch({ type: "fatal", message: t("projectShell.folderMissing") });
          return;
        }
        setConversations(availableConversations);
        const availableIds = new Set(availableConversations.map((item) => item.id));
        const requestedConversation = availableConversations.find((item) => item.id === conversationId);
        // Without one asked for, the project opens on the tabs left open, not on its newest conversation.
        const stored = readProjectChatTabs(projectId);
        const lastOpen = requestedConversation ? undefined : lastOpenChat(stored, availableIds);
        let selected = requestedConversation ?? availableConversations.find((item) => item.id === lastOpen) ?? availableConversations[0];
        if (!selected) {
          selected = await createConversation(projectId);
          availableIds.add(selected.id);
        }
        if (disposed) return;
        if (!requestedConversation) {
          if (availableConversations.length === 0) setConversations([selected]);
          onOpenConversation(selected.id, true);
        }
        // Restore persisted open chat tabs for this project, keeping only conversations that still exist.
        const restoredTabs = (stored?.tabs ?? []).filter((tab) => availableIds.has(tab.conversationId));
        if (!restoredTabs.some((tab) => tab.conversationId === selected.id)) {
          restoredTabs.push({ conversationId: selected.id });
        }
        const selectedTab = restoredTabs.find((tab) => tab.conversationId === selected.id);
        const selectedArea = selectedTab?.area ?? "left";
        const nextTabsState: ProjectChatTabsState = {
          tabs: restoredTabs,
          // Tabs left open come back as they were, behind another panel too.
          activeByArea: lastOpen ? stored?.activeByArea : { ...stored?.activeByArea, [selectedArea]: selected.id },
        };
        updateChatTabs(nextTabsState);
        const otherIds = restoredTabs.map((tab) => tab.conversationId).filter((id) => id !== selected.id);
        const [detail, ...otherDetails] = await Promise.all([
          getConversation(projectId, selected.id),
          ...otherIds.map((id) => getConversation(projectId, id).catch(() => undefined)),
        ]);
        if (disposed) return;
        dispatch({
          type: "initialized",
          project,
          detail,
        });
        for (const other of otherDetails) {
          if (other) dispatch({ type: "conversation-tab-loaded", detail: other, focus: false });
        }
        subscribe(detail);
        if (runtime.recovered) setWorkspaceRevision((value) => value + 1);
      } catch (error) {
        if (!disposed) dispatch({ type: "fatal", message: errorMessage(error) });
      }
    }

    void bootstrap();
    return () => {
      disposed = true;
      unsubscribeEvents.current?.();
      unsubscribeEvents.current = undefined;
    };
  }, [projectId, runtime.generation, runtime.status]);

  const previewSupported = supportsWebPreview(state.project);
  useEffect(() => {
    if (!previewSupported || unfinishedRestore || runtime.status !== "ready") return;
    const leaseId = crypto.randomUUID();
    void acquirePreview(projectId, leaseId, true, previewPaused).catch(() => {});
    const timer = setInterval(() => { void acquirePreview(projectId, leaseId).catch(() => {}); }, 20_000);
    return () => { clearInterval(timer); void releasePreview(projectId, leaseId).catch(() => {}); };
  }, [projectId, previewSupported, unfinishedRestore, runtime.generation, runtime.status]);

  const openChatTab = useCallback(async (targetConversationId: string, preferredArea?: AreaId, replace = false): Promise<void> => {
    const base = latestLayout.current.layout;
    const baseChatArea = (base && areaOf(base, "chat")) ?? "left";
    const existingTab = latestChatTabs.current.tabs.find((tab) => tab.conversationId === targetConversationId);
    const targetArea = existingTab?.area ?? preferredArea ?? baseChatArea;
    updateChatTabs((prev) => {
      const exists = prev.tabs.some((tab) => tab.conversationId === targetConversationId);
      const tabs = exists
        ? prev.tabs
        : [...prev.tabs, targetArea === baseChatArea ? { conversationId: targetConversationId } : { conversationId: targetConversationId, area: targetArea }];
      return {
        tabs,
        activeByArea: { ...prev.activeByArea, [targetArea]: targetConversationId },
      };
    });
    if (base && latestLayout.current.offered.includes("chat")) {
      if (!areaOf(base, "chat")) changeLayout(showPanel(base, "chat", targetArea));
      else if (targetArea === baseChatArea && base[baseChatArea].active !== "chat") changeLayout(showPanel(base, "chat", baseChatArea));
    }
    if (targetConversationId in openConversationsRef.current) {
      dispatch({ type: "conversation-tab-focused", conversationId: targetConversationId });
      if (targetConversationId !== routeConversation.current) onOpenConversation(targetConversationId, replace);
      return;
    }
    if (targetConversationId !== routeConversation.current) onOpenConversation(targetConversationId, replace);
    if (loadingTabsRef.current.has(targetConversationId)) return;
    loadingTabsRef.current.add(targetConversationId);
    try {
      const detail = await getConversation(projectId, targetConversationId);
      if (detail?.conversation) dispatch({ type: "conversation-tab-loaded", detail, focus: true });
    } catch (error) {
      dispatch({ type: "notice", message: errorMessage(error) });
    } finally {
      loadingTabsRef.current.delete(targetConversationId);
    }
  }, [projectId, onOpenConversation, updateChatTabs]);

  useEffect(() => {
    if (!state.project || state.phase !== "ready" || !conversationId || state.conversation?.id === conversationId || loadingTabsRef.current.has(conversationId)) return;
    let disposed = false;
    async function syncRouteConversation() {
      if (conversationId! in openConversationsRef.current) {
        await openChatTab(conversationId!, undefined, true);
        return;
      }
      try {
        const availableConversations = await listConversations(projectId);
        if (disposed) return;
        setConversations(availableConversations);
        const requestedConversation = availableConversations.find((item) => item.id === conversationId);
        if (!requestedConversation) {
          const selected = availableConversations[0];
          if (selected) onOpenConversation(selected.id, true);
          return;
        }
        await openChatTab(requestedConversation.id, undefined, true);
      } catch (error) {
        if (!disposed) dispatch({ type: "notice", message: errorMessage(error) });
      }
    }
    void syncRouteConversation();
    return () => { disposed = true; };
  }, [projectId, conversationId, state.project?.id, state.phase, state.conversation?.id, openChatTab]);

  useEffect(() => {
    const project = state.project;
    const conversation = state.conversation;
    if (
      state.connection !== "open" || !project || !conversation || conversation.id !== conversationId ||
      !initialPrompt || initialPromptAttempted.current || initialPrompt.generation !== runtime.generation || runtime.status !== "ready"
    ) return;
    sendInitialPrompt();
  }, [state.connection, state.project?.id, state.conversation?.id, conversationId, initialPrompt, runtime.generation, runtime.status]);

  useEffect(() => {
    // A message held while the service restarted is never sent on its own: it goes back to the input box.
    if (
      !state.project || !state.conversation || state.conversation.id !== conversationId ||
      !initialPrompt || initialPromptAttempted.current || initialPrompt.generation === runtime.generation
    ) return;
    initialPromptAttempted.current = true;
    returnInitialPrompt(state.conversation.id, t("projectShell.promptPaused"));
  }, [state.project?.id, state.conversation?.id, conversationId, initialPrompt, runtime.generation]);

  function sendInitialPrompt(): void {
    const project = state.project;
    const conversation = state.conversation;
    if (!initialPrompt || !project || !conversation || conversation.id !== conversationId || sendingInitialPrompt || runtime.status !== "ready") return;
    initialPromptAttempted.current = true;
    setSendingInitialPrompt(true);
    notifyPromptSent();
    // Plan is a switch on the conversation's input box; a first message sent in plan mode turns it on there.
    if (initialPrompt.mode === "planning") composerDrafts.get({ projectId: project.id, conversationId: conversation.id }).update({ planning: true });
    void sendPrompt(project.id, conversation.id, initialPrompt.prompt, [], initialPrompt.images, initialPrompt.mode, initialPrompt.mentions, initialPrompt.attachments).then(() => {
      readStartingSettings(project.id, conversation.id);
      if (initialPrompt.images.length || initialPrompt.attachments?.length) setWorkspaceRevision((value) => value + 1);
      onInitialPromptHandled?.();
    }, (error) => {
      // Only a refusal is certainly not sent. A request lost on the way may have started the
      // turn, so the message is not offered again, where sending it would make a second turn.
      if (!(error instanceof ApiError)) {
        dispatch({ type: "notice", message: errorMessage(error) });
        onInitialPromptHandled?.();
        return;
      }
      // A project that isn't set up says what to do in its panel; any other refusal is shown as one.
      const notReady = revealSetupPanel(error);
      returnInitialPrompt(conversation.id, notReady ? t("projectShell.promptReturnedBecause", { reason: errorMessage(error) }) : t("projectShell.promptReturned"));
      if (!notReady) dispatch({ type: "notice", message: errorMessage(error) });
    }).finally(() => setSendingInitialPrompt(false));
  }

  /** Puts a new project's first message, which was not sent, back in the input box to send again or change. */
  function returnInitialPrompt(target: string, reason: string): void {
    if (!initialPrompt) return;
    const { prompt, mentions, images, mode, attachments = [] } = initialPrompt;
    composerDrafts.get({ projectId, conversationId: target }).update((current) => ({
      prompt: current.prompt.trim() ? `${prompt}\n${current.prompt}` : prompt,
      mentions: [...mentions, ...current.mentions],
      planning: current.planning || mode === "planning",
      attachments: [...current.attachments, ...images.map(imageAttachment)],
      uploaded: attachments.length ? [...current.uploaded ?? [], ...attachments] : current.uploaded,
      focusRequestId: crypto.randomUUID(),
    }));
    setInitialPromptReturned(reason);
    onInitialPromptHandled?.();
  }

  const activeConversationIds = useMemo(() => {
    const ids = new Set<string>(runningFromStream);
    for (const [id, pane] of Object.entries(state.openConversations)) {
      const running = pane.agent.status === "running" || pane.agent.status === "cancelling"
        || pane.turns.some((turn) => turn.status === "inProgress");
      if (running) ids.add(id);
    }
    if (state.conversation?.id && (state.agent.status === "running" || state.agent.status === "cancelling")) {
      ids.add(state.conversation.id);
    }
    return ids;
  }, [runningFromStream, state.openConversations, state.conversation?.id, state.agent.status]);

  const project = state.project;
  const conversation = state.conversation;
  const publishDialogStatus = publishDialog?.projectId === project?.id ? publishDialog?.status : undefined;

  const activeTurn = state.turns.findLast((turn) => turn.status === "inProgress");
  const questionnaire = activeTurn?.items.find((item): item is Extract<ThreadItem, { type: "userInputRequest" }> => (
    item.type === "userInputRequest" && item.status === "inProgress"
  ));
  const approvals = (activeTurn?.items ?? []).filter((item): item is Extract<ThreadItem, { type: "approvalRequest" }> => (
    item.type === "approvalRequest" && item.status === "inProgress"
  ));
  const approval = approvals[0];
  const currentConversationBusy = Boolean(activeTurn);
  const agentBusy = sendingInitialPrompt || activeConversationIds.size > 0;

  useEffect(() => {
    if (runtime.recovered || !project || !isWebRuntimeProjectType(project.type) || auth.state.status !== "signed-in" || state.phase !== "ready" || publishing || agentBusy) return;
    const pending = takePendingPublish(sessionStorage, project.id);
    if (pending) void publish(pending).catch(() => undefined);
  }, [auth.state.status, state.phase, project?.id, project?.type, agentBusy, publishing]);

  useNotificationView(state.project?.id, state.conversation?.id);

  const canvasOpen = designShown || project?.type === "asset-canvas";
  // The canvas's selection goes with the message while the canvas shows.
  const designChipKey = designContext ? `design:${designContext.text}` : undefined;
  const currentDesignContext = canvasOpen && designChipKey !== dismissedDesign ? designContext : undefined;
  // What showing plugin panels say the person is looking at, unless the person removed it.
  const shownPanelContexts = [...panelContexts].flatMap(([id, value]) => {
    const panel = pluginPanels.get(id);
    const key = `panel:${id}:${value.label}\n${value.text}`;
    return panel && visible.includes(id) && !dismissedPanelContexts.has(key)
      ? [{ key, context: { kind: "plugin-panel" as const, label: panelContextLabel(panel.title, value.label), text: value.text } }]
      : [];
  }).slice(0, MAX_PANEL_CONTEXTS);
  const chatContexts = [...(currentDesignContext ? [{ key: designChipKey!, kind: currentDesignContext.kind, label: currentDesignContext.label }] : []),
    ...previewPicks.map(({ key, context }) => ({ key, kind: context.kind, label: context.label })),
    ...shownPanelContexts.map(({ key, context }) => ({ key, kind: context.kind, label: context.label }))].filter((chip) => chip !== undefined);

  // Sending gives a conversation with no model the one its picker shows; read it back so the controls follow it.
  function readStartingSettings(projectId: string, conversationId: string): void {
    const existing = openConversationsRef.current[conversationId]?.settings.model ?? state.settings.model;
    if (existing) return;
    void getConversation(projectId, conversationId)
      .then((detail) => dispatch({ type: "conversation-settings", conversationId, settings: detail.settings }))
      .catch(() => undefined);
  }

  async function submitPrompt(nextPrompt: string, mentions: PluginMention[], images: PromptImage[], mode: PromptMode, attachments: PromptAttachment[] = [], references: PromptReference[] = [], designContexts: PromptContext[] = []): Promise<boolean> {
    if (!project || !conversation) return false;
    dispatch({ type: "notice", message: undefined });
    try {
      await saveDesign.current?.();
      notifyPromptSent();
      const picks = previewPicks;
      const sent = [...designContexts, ...(currentDesignContext ? [currentDesignContext] : []), ...picks.map((item) => item.context)];
      await sendPrompt(project.id, conversation.id, nextPrompt, references, images, mode, mentions, attachments, [...sent, ...shownPanelContexts.slice(0, Math.max(0, MAX_PROMPT_CONTEXTS - sent.length)).map((item) => item.context)]);
      readStartingSettings(project.id, conversation.id);
      if (picks.length) setPreviewPicks((current) => current.filter((item) => !picks.includes(item)));
      if (images.length || attachments.length) setWorkspaceRevision((value) => value + 1);
      setInitialPromptReturned(undefined);
      return true;
    } catch (error) {
      revealSetupPanel(error);
      dispatch({ type: "notice", message: errorMessage(error) });
      return false;
    }
  }

  /** A prompt refused until a plugin type's project is set up opens the panel that sets it up. */
  function revealSetupPanel(error: unknown): boolean {
    if (!(error instanceof ApiError) || error.code !== "project-not-ready" || !error.panel) return false;
    const at = error.panel.lastIndexOf(":");
    revealPanel(pluginPanelId({ plugin: error.panel.slice(0, at), id: error.panel.slice(at + 1) }));
    return true;
  }

  const loadedConversationId = conversation?.id;
  const turnChangesDisabled = agentBusy || restoring || unfinishedRestore || publishing || state.connection !== "open";
  const fileControls = useMemo((): TurnChangesControls | undefined => {
    if (loadedConversationId === undefined) return undefined;
    const change = (operation: typeof undoCheckpoint): TurnChangesControls["undo"] => async (checkpointId, conflicts, expected) => {
      setRestoring(true);
      try {
        await saveDesign.current?.();
        return { status: "done", ...await operation(projectId, loadedConversationId, checkpointId, conflicts, expected) };
      } catch (error) {
        if (error instanceof ApiError && error.status === 409 && error.conflicts) {
          return { status: "conflicts", conflicts: error.conflicts, blocked: Boolean(error.blocked) };
        }
        if (leftUnfinished(error)) setUnfinishedRestore(true);
        return { status: "failed", message: errorMessage(error) };
      } finally { setRestoring(false); }
    };
    return {
      disabled: turnChangesDisabled,
      load: (checkpointId) => getCheckpointChanges(projectId, loadedConversationId, checkpointId),
      file: (checkpointId, path) => getCheckpointFile(projectId, loadedConversationId, checkpointId, path),
      undo: change(undoCheckpoint),
      reapply: change(reapplyCheckpoint),
    };
  }, [projectId, loadedConversationId, turnChangesDisabled]);
  // Apart from the above, so a renamed conversation doesn't make every turn load its files again.
  const turnChanges = useMemo(() => fileControls && {
    ...fileControls,
    conversationTitle: (id: string) => conversationTitle(conversations, id),
    openConversation: (id: string) => void openChatTab(id),
  }, [fileControls, conversations, openChatTab]);

  async function restartPreview(updated = project, reinstall = false) {
    if (!updated || updated.preview.status === "starting") return;
    dispatch({ type: "notice", message: undefined });
    try {
      await startPreview(updated.id, reinstall);
    } catch (error) {
      if (error instanceof ApiError && error.code === "PREVIEW_CANCELLED") return;
      dispatch({ type: "notice", message: errorMessage(error) });
    }
  }

  async function publish(details: PublishDetails): Promise<boolean> {
    if (!project || publishing || agentBusy) return false;
    const resumeAfterWebSignIn = !window.ohMyGameDesktop && auth.state.status !== "signed-in";
    if (resumeAfterWebSignIn) rememberPendingPublish(sessionStorage, project.id, details);
    setPublishing(true);
    dispatch({ type: "notice", message: undefined });
    try {
      const accessToken = await auth.requestAccessToken();
      if (!accessToken) {
        if (resumeAfterWebSignIn) forgetPendingPublish(sessionStorage);
        return false;
      }
      forgetPendingPublish(sessionStorage);
      const result = await publishProject(project.id, accessToken, details);
      const publication = publicationOf(result.game);
      dispatch({ type: "publication-updated", projectId: project.id, publication });
      setPublishDialog({ projectId: project.id, status: "success" });
      return true;
    } catch (error) {
      dispatch({ type: "notice", message: errorMessage(error) });
      throw error;
    } finally {
      setPublishing(false);
    }
  }

  async function newConversation(preferredArea?: AreaId) {
    if (!project || creatingConversation) return;
    setCreatingConversation(true);
    dispatch({ type: "notice", message: undefined });
    try {
      // A new conversation stays with the coding agent the person was using; otherwise it takes the default model.
      const current = state.settings.model;
      const created = await createConversation(project.id, current && isAgentRuntimeId(current.provider) ? current : undefined);
      setConversations((items) => [created, ...items.filter((item) => item.id !== created.id)]);
      setCreatingConversation(false);
      await openChatTab(created.id, preferredArea);
    } catch (error) {
      dispatch({ type: "notice", message: errorMessage(error) });
      setCreatingConversation(false);
    }
  }

  async function rename(conversationId: string, title: string): Promise<void> {
    if (!project) return;
    const renamed = await renameConversation(project.id, conversationId, title);
    setConversations((items) => items.map((item) => item.id === renamed.id ? renamed : item));
  }

  // An archived conversation leaves the list and closes its tab; if focused, move to another open tab or conversation.
  async function archive(conversationId: string): Promise<void> {
    if (!project) return;
    await archiveConversation(project.id, conversationId);
    setConversations((items) => items.filter((item) => item.id !== conversationId));
    const remainingTabs = latestChatTabs.current.tabs.filter((tab) => tab.conversationId !== conversationId);
    const nextOpen = remainingTabs[0]?.conversationId;
    dispatch({ type: "conversation-tab-closed", conversationId, nextConversationId: nextOpen });
    if (remainingTabs.length !== latestChatTabs.current.tabs.length) {
      updateChatTabs((prev) => {
        const activeByArea: Partial<Record<AreaId, string>> = {};
        for (const [area, activeId] of Object.entries(prev.activeByArea ?? {}) as Array<[AreaId, string]>) {
          if (activeId !== conversationId) activeByArea[area] = activeId;
        }
        return { tabs: remainingTabs, activeByArea };
      });
    }
    if (conversationId !== routeConversation.current) return;
    const next = nextOpen ?? latestConversations.current.find((item) => item.id !== conversationId)?.id;
    if (next) await openChatTab(next, undefined, true);
    else await newConversation();
  }

  async function unarchive(conversationId: string): Promise<void> {
    if (!project) return;
    const restored = await unarchiveConversation(project.id, conversationId);
    setConversations((items) => [restored, ...items.filter((item) => item.id !== restored.id)].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)));
  }

  useLeaveGuard(() => saveDesign.current?.(), (cause) => {
    dispatch({ type: "notice", message: errorMessage(cause) });
  });

  const [exporting, setExporting] = useState<"project" | "web">();
  const openProjectFile = window.ohMyGameDesktop?.openProjectFile;
  // The project file from the project menu, or the web build from Publish.
  async function exportFile(kind: "project" | "web"): Promise<void> {
    if (!project || exporting) return;
    setExporting(kind);
    // A restore while the edits save makes the build fail rather than build the restored files.
    const version = workspaceVersion(project.id);
    try {
      // Both are read from disk, so pending edits are saved first.
      await saveDesign.current?.();
      await desktopSave.flush();
      const file = kind === "web" ? await buildWebGame(project.id, version) : await exportProject(project.id);
      const url = URL.createObjectURL(file);
      const link = document.createElement("a");
      link.href = url;
      link.download = kind === "web" ? `${project.name} (${t("workspace.webBuildSuffix")}).zip` : `${project.name}.zip`;
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 0);
    } catch (cause) {
      dispatch({ type: "notice", message: errorMessage(cause) });
    } finally {
      setExporting(undefined);
    }
  }
  async function renameTo(input: string): Promise<void> {
    const name = input.trim();
    if (!project || !name || name === project.name) return;
    try {
      const updated = await renameProject(project.id, name);
      dispatch({ type: "project-updated", project: updated });
      refreshSidebarProject(updated);
    } catch (cause) {
      dispatch({ type: "notice", message: errorMessage(cause) });
    }
  }
  /**
   * Runs a plugin command where its manifest says: the chat, a panel, a page,
   * a link, or the plugin's code. Resolves to what its code returned, or why
   * it failed, which it has already shown.
   */
  async function runProjectPluginCommand(command: ProjectPluginCommand, target?: PluginCommandTarget): Promise<{ result?: unknown; error?: string }> {
    if (!project) return {};
    const run = command.run;
    if ("prompt" in run) {
      const prompt = commandPrompt(run);
      if (run.insert) requestPrompt(prompt);
      else if (await submitPrompt(prompt, [], [], "normal")) revealPanel("chat");
      else return { error: "The message wasn't sent" };
      return {};
    }
    if ("openPanel" in run) {
      openPluginPanel(command.plugin, run.openPanel, run.state);
      return {};
    }
    if ("openSettings" in run) {
      window.location.hash = pluginHash(command.plugin);
      return {};
    }
    if ("url" in run) {
      // The manifest only checks that it starts with https://.
      const url = URL.canParse(run.url) ? new URL(run.url) : undefined;
      if (url) setPluginLink({ url });
      else {
        toast({ title: command.title, description: t("pluginCommands.badLink"), tone: "danger" });
        return { error: "The command's link isn't a valid web address" };
      }
      return {};
    }
    try {
      await saveBeforeBuild(command);
      const input = "native" in run && run.input ? target?.input : undefined;
      const { result, change } = await runPluginCommand(project.id, command.id, input);
      showPluginChange(command.title, change);
      return { result };
    } catch (cause) {
      const error = errorMessage(cause);
      toast({ title: command.title, description: t("pluginLog.commandFailed", { plugin: command.plugin, error }), tone: "danger",
        action: { label: t("pluginLog.viewLog"), onClick: () => setPluginLog(command.plugin) } });
      return { error };
    }
  }
  /** Turns a plugin off in this project, as from a panel that stopped responding. */
  function turnPluginOff(plugin: string): void {
    void setProjectPlugin(projectId, plugin, false).then(
      () => setCapabilitiesRevision((value) => value + 1),
      (cause: unknown) => toast({ title: plugin, description: errorMessage(cause), tone: "danger" }),
    );
  }
  /** A build is read from disk, so pending edits are saved first, as for Export web build. */
  async function saveBeforeBuild(command: ProjectPluginCommand | undefined): Promise<void> {
    if (!command || !("native" in command.run) || command.run.build !== "web") return;
    await saveDesign.current?.();
    await desktopSave.flush();
  }
  /** Answers a plugin page's question, and lets another be asked. */
  function answerPluginConfirm(yes: boolean): void {
    pluginConfirmOpen.current = false;
    pluginConfirm?.answer(yes);
    setPluginConfirm(undefined);
  }
  /** Says a plugin's code ran, with Undo when it changed files. */
  function showPluginChange(title: string, change: { id: string; changed: string[] } | undefined): void {
    if (!project) return;
    const projectId = project.id;
    if (change?.changed.length) setWorkspaceRevision((value) => value + 1);
    toast({
      title: t("pluginCommands.done", { title }),
      ...(change?.changed.length ? {
        description: t("pluginChanges.files", { count: change.changed.length }),
        action: { label: t("pluginChanges.undo"), onClick: () => void undoProjectPluginChange(projectId, change.id).then(
          () => setWorkspaceRevision((value) => value + 1),
          (cause: unknown) => toast({ title: t("pluginChanges.undo"), description: errorMessage(cause), tone: "danger" }),
        ) },
      } : {}),
    });
  }
  /** Menu entries for the plugin commands a slot shows. */
  function pluginCommandEntries(slot: string): MenuEntry[] {
    const commands = commandsForSlot(plugins.commands, slot, plugins.when);
    return commands.length ? ["separator", ...commands.map((command): MenuEntry => ({ label: command.title, icon: <Plug size="sm" />, onSelect: () => void runProjectPluginCommand(command) }))] : [];
  }
  /** Refreshes the views of the project's files once a page's change to them lands. */
  async function changedFiles<T>(change: Promise<T>): Promise<T> {
    const result = await change;
    setWorkspaceRevision((value) => value + 1);
    return result;
  }
  /** A plugin's page in its panel, talking to the app through its frame. */
  function pluginPanelContent(panel: PluginPanel, shown: boolean) {
    const current = project!;
    // A draft is previewed where it is made, so it has none of an installed plugin's controls.
    const draft = panel.draft === true;
    // A draft's files are the workspace's playground, so the workspace's changed paths aren't its own; it hears only that files changed.
    const id = pluginPanelId(panel);
    return <PluginFrame url={panel.url!} title={panel.title} visible={shown} progress={pluginProgress}
      open={panelOpens[id]} onOpenHeard={(heard) => setPanelOpens((opens) => {
        if (opens[id] !== heard) return opens;
        const { [id]: _heard, ...rest } = opens;
        return rest;
      })} filesRevision={workspaceRevision} fileChange={draft ? undefined : pluginFileChange} onToolbarRun={onPluginToolbarRun}
      // Only an installed plugin's tools are called; a draft's run where it is made.
      onTools={draft ? undefined : (host) => { if (host) pageToolHosts.set(id, host); else pageToolHosts.delete(id); }}
      context={{
      plugin: { id: panel.plugin, version: panel.version, panel: panel.id },
      browserQuotaProject: draft ? undefined : current.id,
      ...(panel.accent ? { accent: panel.accent } : {}),
      // Under the plugin's id, which it can't choose as it can a panel's title.
      toast: (message, tone) => toast({ title: draft ? t("pluginBuilder.previewPanel", { title: panel.title }) : panel.plugin, description: message, ...(tone ? { tone } : {}) }),
      reportError: (message) => {
        // A plugin the project carries keeps its page's errors in the project too, where its agent reads them;
        // one the project made for itself has no plugin log to show.
        if (panel.copy) {
          void reportProjectPluginError(current.id, panel.plugin, message).catch(() => {});
          if (panel.plugin.startsWith("project/")) return;
        }
        void reportPluginPanelError(panel.plugin, `${panel.title}: ${message}`).catch(() => {});
        // A draft's errors go to its log, where the workspace's agent reads them.
        if (draft || pluginErrorsShown.current.has(panel.plugin)) return;
        pluginErrorsShown.current.add(panel.plugin);
        toast({ title: panel.plugin, description: t("pluginLog.panelError", { plugin: panel.plugin }), tone: "danger",
          action: { label: t("pluginLog.viewLog"), onClick: () => setPluginLog(panel.plugin) } });
      },
      // The type's own plugin can't be turned off in its project; Reload is left.
      ...(panel.capabilities.net?.length ? { fetch: (request: Parameters<typeof pluginNetFetch>[2]) => pluginNetFetch(current.id, panel.plugin, request) } : {}),
      ...(draft || panel.plugin === current.pluginType?.plugin ? {} : { turnOff: () => turnPluginOff(panel.plugin) }),
      confirm: (request) => new Promise<boolean>((resolve, reject) => {
        if (pluginConfirmOpen.current) {
          reject(new Error("Another question is waiting for an answer"));
          return;
        }
        pluginConfirmOpen.current = true;
        setPluginConfirm({ panel: pluginPanelId(panel), plugin: draft ? t("pluginBuilder.previewPanel", { title: panel.title }) : panel.plugin, request, answer: resolve });
      }),
      ...(browserProjectId ? { openBrowser: openInBrowserPanel } : {}),
      // Its own plugin's panels only, as this project shows them.
      panelIds: plugins.panels.filter((item) => item.plugin === panel.plugin && item.draft === panel.draft).map((item) => item.id),
      openPanel: (target, opened) => {
        if (!latestPanels.current.some((item) => item.plugin === panel.plugin && item.id === target && item.draft === panel.draft))
          throw new Error(`${panel.plugin} has no panel named ${target} in this project`);
        openPluginPanel(panel.plugin, target, opened);
      },
      locale: language,
      capabilities: panel.capabilities,
      commands: panel.commands,
      project: () => ({ name: current.name, type: current.pluginType?.id ?? current.type }),
      fillComposer: (text, files) => {
        if (!state.conversation) throw new Error("There is no conversation to fill");
        // Checked before anything goes in, so a page's files that don't fit leave the composer as it was.
        const draft = composerDrafts.get({ projectId, conversationId: state.conversation.id });
        const attachments = files.length ? appendAttachments(draft.getSnapshot().attachments, attachmentFiles(files)) : undefined;
        if (attachments) draft.update({ attachments });
        if (text) requestPrompt(text);
        else revealPanel("chat");
      },
      setContext: (value) => setPanelContexts((contexts) => {
        const next = new Map(contexts);
        if (value) next.set(id, value);
        else next.delete(id);
        return next;
      }),
      history: (limit) => getPluginHistory(current.id, panel.plugin, limit),
      usage: () => getPluginUsage(current.id, panel.plugin),
      // The Library is the person's, beyond this project, so each file a page adds says so.
      // A draft's preview doesn't add to it.
      ...(draft ? {} : { library: {
        add: async (name: string, contents: Blob, prompt?: string) => {
          const asset = await addPluginLibraryAsset(current.id, panel.plugin, name, contents, prompt);
          toast({ title: panel.plugin, description: t("pluginLibrary.added", { name: asset.name }), tone: "success" });
          return asset;
        },
      } }),
      models: {
        list: () => listPluginModels(current.id, panel.plugin),
        complete: (body, signal) => completePluginModel(current.id, panel.plugin, body, signal),
      },
      media: {
        models: (media, kind) => listPluginGenerationModels(current.id, panel.plugin, media, kind),
        generate: (body, signal) => generatePluginMedia(current.id, panel.plugin, body, signal),
      },
      // The daemon runs it with the plugin's tools and keeps its conversation, which a draft doesn't have.
      ...(draft ? {} : { assistant: {
        run: (body: Record<string, unknown>, onEvent: Parameters<typeof runPluginAssistant>[4], signal: AbortSignal) => runPluginAssistant(current.id, panel.plugin, panel.id, body, onEvent, signal),
        history: () => getPluginAssistantHistory(current.id, panel.plugin, panel.id),
        clear: () => clearPluginAssistant(current.id, panel.plugin, panel.id),
      } }),
      storage: {
        get: (key) => getPluginPageValue(current.id, panel.plugin, key),
        set: (key, value) => setPluginPageValue(current.id, panel.plugin, key, value),
      },
      files: {
        list: (options) => listPluginFiles(current.id, panel.plugin, options, panel.id),
        read: (filePath) => readPluginFile(current.id, panel.plugin, filePath, panel.id),
        // What a page changes shows in the app's views and history like any other change.
        write: (filePath, contents) => changedFiles(writePluginFile(current.id, panel.plugin, filePath, contents, panel.id)),
        createFolder: (folderPath) => changedFiles(createPluginFolder(current.id, panel.plugin, folderPath, panel.id)),
        move: (from, to) => changedFiles(movePluginFile(current.id, panel.plugin, from, to, panel.id)),
        delete: (filePath) => changedFiles(deletePluginFile(current.id, panel.plugin, filePath, panel.id)),
      },
      runCommand: async (command, input) => {
        const id = `${panel.plugin}:${command}`;
        // A draft isn't installed, so its commands come with its panel, and its code runs in its workspace.
        if (draft) return runDraftCommand(panel, command, input);
        const found = plugins.commands.find((item) => item.id === id);
        // Commands that run in the app run here; the page only gets back that they did.
        const action = pageCommand(panel, found);
        if (input !== undefined && action.kind !== "plugin") throw new Error(`${id} runs in the app and takes no input`);
        if (action.kind === "fill") requestPrompt(action.text);
        else if (action.kind === "app") await runProjectPluginCommand(action.command);
        if (action.kind !== "plugin") return null;
        await saveBeforeBuild(found);
        const { result, change } = await runPluginCommand(current.id, id, input);
        if (change?.changed.length) showPluginChange(found?.title ?? command, change);
        return result;
      },
    }} />;
  }
  /**
   * A Plugin Builder draft's page runs one of the draft's commands, as an
   * installed plugin's page runs its own: the app's kinds here, its code in
   * the draft's workspace, once the person allowed it there.
   */
  async function runDraftCommand(panel: PluginPanel, command: string, input: unknown): Promise<unknown> {
    const setupId = draftSetupId(panel.plugin);
    const found = panel.draftCommands?.find((item) => item.id === `${panel.plugin}:${command}`);
    if (!setupId || !found) throw new Error(`${panel.plugin} has no command ${command}`);
    const action = pageCommand(panel, found);
    if (input !== undefined && action.kind !== "plugin") throw new Error(`${command} runs in the app and takes no input`);
    if (action.kind === "fill") requestPrompt(action.text);
    else if (action.kind === "app") {
      if ("openSettings" in found.run) throw new Error("A draft's settings are filled in once it is installed");
      await runProjectPluginCommand(action.command);
    }
    if (action.kind !== "plugin") return null;
    const { result, change } = await runDraftPageCommand(setupId, command, input);
    if (change?.changed.length) showPluginChange(found.title, change);
    return result;
  }
  /** A plugin panel's commands in its toolbar; the page hears how each one went. */
  function pluginPanelToolbar(panel: PluginPanel) {
    const commands = commandsForSlot(plugins.commands, "panel.toolbar", plugins.when).filter((command) => command.plugin === panel.plugin);
    const toolbar = <PluginPanelToolbar commands={commands} onRun={async (command) => {
      const outcome = await runProjectPluginCommand(command);
      for (const listener of pluginToolbarRuns) listener({ command: command.id, ...outcome });
    }} />;
    // A plugin the project made for itself can be changed by its agent, and can become a plugin for every project.
    const askAgent = () => requestPrompt(`Change this project's "${panel.title}" panel, from its own plugin ${panel.plugin} in ${PROJECT_PLUGINS_DIRECTORY}/${panel.plugin}/. Read project_guide({ topic: "plugins" }) first. What to change: `);
    if (!panel.plugin.startsWith("project/")) return toolbar;
    return <>
      <PanelTool id="ask-agent" menu={[{ label: t("projectPlugins.askAgent"), icon: <Pencil size="sm" />, onSelect: askAgent }]}>
        <IconButton size="sm" label={t("projectPlugins.askAgent")} onClick={askAgent}><Pencil size="sm" /></IconButton>
      </PanelTool>
      <PanelTool id="make-shared" menu={[{ label: t("projectPlugins.makeShared"), icon: <Package size="sm" />, onSelect: () => void makeSharedPlugin(panel.plugin) }]}>
        <IconButton size="sm" label={t("projectPlugins.makeShared")} onClick={() => void makeSharedPlugin(panel.plugin)}><Package size="sm" /></IconButton>
      </PanelTool>
      {toolbar}
    </>;
  }
  /** Starts a Plugin Builder workspace from a plugin the project made for itself, with a request for its agent waiting; once, however often it is clicked. */
  async function makeSharedPlugin(plugin: string): Promise<void> {
    if (!project || makingPlugin.current) return;
    makingPlugin.current = true;
    try {
      const { id, prompt } = await makeProjectPluginShared(project.id, plugin);
      openPluginWorkspace(id, prompt);
    } catch (cause) {
      toast({ title: t("projectPlugins.makeShared"), description: errorMessage(cause), tone: "danger" });
    } finally {
      makingPlugin.current = false;
    }
  }
  // A panel just made opens in the center once the project's plugins list it.
  // One in a project from elsewhere waits for its first Play or message, as its plugins do.
  useEffect(() => {
    if (!madePanel) return;
    if (madePanel.projectId !== state.project?.id) setMadePanel(undefined);
    else if (pluginPanels.has(madePanel.panel)) {
      setMadePanel(undefined);
      revealPanel(madePanel.panel);
    }
  }, [madePanel, plugins.panels, state.project?.id]);
  // Web projects add a tab of their own to the project's settings.
  const workspaceSettingsTab = project && coding && project.pluginType?.preview !== "native" && isWebRuntimeProjectType(project.type) ? t("projectSettings.tab.preview") : undefined;
  const projectMenu: MenuEntry[] = [
    { label: t("projectShell.settings"), icon: <Settings size="sm" />, disabled: !project, onSelect: () => setSettingsTab("general") },
    { label: t("projectPlugins.menu"), icon: <Plug size="sm" />, disabled: !project, onSelect: () => setPluginsOpen(true) },
    { label: t("projectPlugins.newPanel"), icon: <Widget size="sm" />, disabled: !project, onSelect: () => setNewPanelOpen(true) },
    "separator",
    ...(openProjectFile && project ? [{ label: t("projectCard.openFolder"), icon: <FolderOpen size="sm" />, onSelect: () => {
      void openProjectFile(project.id, ".", "default").catch((cause: unknown) => dispatch({ type: "notice", message: errorMessage(cause) }));
    } }] : []),
    { label: exporting === "project" ? t("projectCard.exporting") : t("projectCard.export"), icon: <Download size="sm" />, disabled: !project || !!exporting, onSelect: () => void exportFile("project") },
    ...pluginCommandEntries("project.menu"),
  ];
  const publishCommands = project ? commandsForSlot(plugins.commands, "project.publish", plugins.when) : [];
  // The game's toolbar and the canvas show their own slots, deep in the workspace.
  const runCommandRef = useRef(runProjectPluginCommand);
  runCommandRef.current = runProjectPluginCommand;
  const pluginSlots = useMemo(() => ({
    commands: project ? plugins.commands : [], when: plugins.when,
    run: (command: ProjectPluginCommand, target?: PluginCommandTarget) => runCommandRef.current(command, target),
    waiting: project ? plugins.waiting : [],
    // Allowing it here is the person's choice in this project, as in its Plugins sheet.
    allow: async (id: string) => {
      await setProjectPlugin(projectId, id, true);
      setCapabilitiesRevision((value) => value + 1);
    },
  }), [!!project, plugins.commands, plugins.when, plugins.waiting, projectId]);
  const publishButton = project ? publishAction(project, { publishing, agentBusy, plugins: publishCommands.length }) : undefined;

  // The code panel opens the file, and comes back if it was closed. A game's
  // workspace brings it forward itself.
  const openWorkspaceFile = useCallback((path: string): void => {
    if (codeBeside) revealPanel("code");
    setOpenFileRequest((current) => ({ path, id: (current?.id ?? 0) + 1 }));
  }, [codeBeside]);
  const addToChat = useCallback((text: string, targetConversationId?: string) => {
    const id = targetConversationId ?? focusedConversationRef.current;
    if (!id) return;
    composerDrafts.get({ projectId, conversationId: id }).update({ reference: { text } });
  }, [projectId]);

  // The design document panel shows whether the next message references it.
  const [referencedDocument, setReferencedDocument] = useState<string>();
  useEffect(() => {
    setReferencedDocument(undefined);
    if (!conversation) return;
    const scope = { projectId, conversationId: conversation.id };
    const read = () => setReferencedDocument(composerDrafts.peek(scope)?.designReference?.references[0]?.path);
    read();
    return composerDrafts.watch(scope, read);
  }, [projectId, conversation?.id]);
  const referenceDocument = useCallback((document: { id: string; title: string } | undefined) => {
    revealPanel("chat");
    if (!conversation) return;
    composerDrafts.get({ projectId, conversationId: conversation.id }).update({ designReference: document ? {
      references: [{ type: "workspace-file", path: canvasDocumentPath(document.id) }],
      context: { kind: "design-document", label: document.title || t("composer.gameDesign"), text: "Reference the saved game design document for this message." },
    } : undefined });
  }, [projectId, conversation?.id]);
  const quoteDocument = useCallback((text: string) => {
    revealPanel("chat");
    addToChat(text);
  }, [addToChat]);

  /** Puts notes in the next message: what they say, where their files are, and their pictures. */
  async function sendNotesToChat(notes: PlaytestNote[]): Promise<void> {
    if (!notes.length) return;
    const pictured = notes.slice(0, MAX_NOTE_PICTURES);
    const files = await Promise.all(pictured.map((note) => fetchPlaytestNoteImage(projectId, note)));
    const text = playtestNotesPrompt(notes, files.length);
    if (!state.conversation) {
      requestPrompt(text);
      return;
    }
    const draft = composerDrafts.get({ projectId, conversationId: state.conversation.id });
    draft.insertPrompt(text);
    draft.update({ attachments: appendAttachments(draft.getSnapshot().attachments, attachmentFiles(files)), focusRequestId: crypto.randomUUID() });
    revealPanel("chat");
  }
  const sendNotesToChatRef = useRef(sendNotesToChat);
  sendNotesToChatRef.current = sendNotesToChat;
  function requestPrompt(text: string): void {
    revealPanel("chat");
    // Before a conversation is open, the text waits for one.
    if (!state.conversation) {
      waitingPrompt.current = text;
      return;
    }
    composerDrafts.get({ projectId, conversationId: state.conversation.id }).insertPrompt(text);
  }
  /** Captures for agents run one at a time, so each puts back the layout it found. */
  const captureQueue = useRef<Promise<unknown>>(Promise.resolve());
  /**
   * Shows a plugin panel, waits until its page (`frame`, a selector) has
   * loaded and drawn, and captures it for an agent. Showing it for the agent
   * isn't the person's choice of layout, so it is put back after, unless
   * something else changed the layout meanwhile, as the person may have. The
   * image, or why there is none, before `deadline` (epoch milliseconds).
   */
  const capturePanel = (target: Pick<PluginPanel, "plugin" | "id">, frame: string, deadline: number, signal?: AbortSignal): Promise<{ image: PanelCapture } | { error: string }> => {
    const run = async (): Promise<{ image: PanelCapture } | { error: string }> => {
      if (signal?.aborted) return { error: "Cancelled" };
      const id = pluginPanelId(target);
      const before = latestLayout.current.current;
      revealPanel(id);
      const shown = latestLayout.current.current;
      try {
        // The panel's page loads once it is placed; it is captured once it has shown.
        const loaded = await waitFor(() => signal?.aborted ? null : pluginNodes.get(id)?.body.querySelector<HTMLIFrameElement>(frame) ?? undefined, deadline);
        if (signal?.aborted) return { error: "Cancelled" };
        if (!loaded) return { error: "The panel didn't finish loading in time." };
        await nextPaint();
        await new Promise((resolve) => setTimeout(resolve, PANEL_CAPTURE_SETTLE_MS));
        if (signal?.aborted) return { error: "Cancelled" };
        const image = await captureElement(pluginNodes.get(id)!.body, PANEL_CAPTURE_MAX_WIDTH);
        if (!image) return { error: "The panel has no size to capture. Ask the person to show it." };
        return { image: {
          panel: target.id, mediaType: image.blob.type === "image/png" ? "image/png" : "image/webp", data: await blobBase64(image.blob),
          width: image.width, height: image.height, theme: currentTheme().appearance,
        } };
      } catch (cause) {
        return { error: `The panel couldn't be captured: ${errorMessage(cause)}` };
      } finally {
        if (before && shown !== before && latestLayout.current.current === shown) {
          latestLayout.current = { ...latestLayout.current, current: before };
          setSaved(before);
          saveLayout(before);
        }
      }
    };
    const result = captureQueue.current.then(run);
    captureQueue.current = result.catch(() => {});
    return result;
  };
  /**
   * Captures a Plugin Builder draft's panel for the workspace's agent, once
   * the preview shows the draft the daemon checked. Only a window that can
   * capture answers, so a browser build open beside the app never answers
   * first; a request past its time, as a replayed one is, is left alone.
   * The latest render's, so it sees the panels and layout as they are.
   */
  const draftCapture = useRef<((request: RuntimeEventData["plugin.draft.capture"]) => Promise<void>) | undefined>(undefined);
  const panelCapture = useRef<((request: RuntimeEventData["plugin.panel.capture"]) => Promise<void>) | undefined>(undefined);
  const pageToolCall = useRef<((request: RuntimeEventData["plugin.page.tool"]) => Promise<void>) | undefined>(undefined);
  const latestPanels = useRef(plugins.panels);
  latestPanels.current = plugins.panels;
  draftCapture.current = async ({ setupId, request, panel, revision, expires }) => {
    if (!window.ohMyGameDesktop?.capturePage || Date.now() > expires) return;
    const answer = (value: Parameters<typeof answerDraftCapture>[2]) => answerDraftCapture(setupId, request, value).catch(() => {});
    // Answered before the daemon stops waiting, so a slow capture says why rather than nothing.
    const deadline = expires - PANEL_CAPTURE_ANSWER_MARGIN_MS;
    const listed = () => latestPanels.current.find((item) => item.draft && (!panel || item.id === panel) && item.url?.includes(`revision=${revision}`));
    if (!listed()) setCapabilitiesRevision((value) => value + 1);
    const target = await waitFor(listed, deadline);
    if (!target) return void await answer({ error: "The workspace's preview hasn't loaded this draft yet. Try again in a moment." });
    await answer(await capturePanel(target, `iframe[data-ready][src*="revision=${revision}"]`, deadline));
  };
  /**
   * Captures a plugin panel of the project for an agent's `panel_screenshot`.
   * A window that can't capture, or doesn't show the panel once it has read
   * its panels again, says why; one that can claims the request first, so
   * only one window shows it.
   */
  panelCapture.current = async ({ request, plugin, panel, expires }) => {
    if (Date.now() > expires || !state.project) return;
    const projectId = state.project.id;
    const answer = (value: Parameters<typeof answerPluginPanelCapture>[2]) => answerPluginPanelCapture(projectId, request, value);
    if (!window.ohMyGameDesktop?.capturePage)
      return void await answer({ declined: "Panels can only be captured in the desktop app; this window is a browser." }).catch(() => {});
    // The daemon may know of a panel this window hasn't read yet, as one a plugin just installed adds.
    const listed = () => latestPanels.current.find((item) => item.plugin === plugin && item.id === panel);
    if (!listed()) setCapabilitiesRevision((value) => value + 1);
    const target = await waitFor(listed, Math.min(expires - PANEL_CAPTURE_ANSWER_MARGIN_MS, Date.now() + PANEL_CAPTURE_LIST_MS));
    if (!target)
      return void await answer({ declined: `${plugin}'s panel ${panel} isn't available in this project's window: the plugin may be off here, or the panel hidden by its \`when\`.` }).catch(() => {});
    if (!await answer({ started: true }).catch(() => false)) return;
    const controller = new AbortController();
    panelCaptures.set(request, controller);
    try {
      const result = await capturePanel(target, "iframe[data-ready]", Date.now() + PANEL_SCREENSHOT_CAPTURE_MS - PANEL_CAPTURE_ANSWER_MARGIN_MS, controller.signal);
      if (controller.signal.aborted) return;
      // An image that couldn't be sent is still an answer, so the agent hears why rather than waiting.
      await answer(result).catch((cause: unknown) => answer({ error: `The capture couldn't be sent: ${errorMessage(cause)}` }).catch(() => {}));
    } finally {
      panelCaptures.delete(request);
    }
  };
  /**
   * A tool a plugin's panel page answers: shows the panel, hands its page
   * the call once it has connected, and answers the daemon. Another window
   * of the project may take the call first; then this one lets it go.
   */
  pageToolCall.current = async ({ request, plugin, version, panel, tool, input, expires }) => {
    if (Date.now() > expires || !state.project) return;
    const projectId = state.project.id;
    const answer = (value: Parameters<typeof answerPluginPageTool>[2]) => answerPluginPageTool(projectId, request, value);
    const id = pluginPanelId({ plugin, id: panel });
    const listed = latestPanels.current.find((item) => pluginPanelId(item) === id && !item.draft);
    // Another window of the project may still take it; the call fails once every window has said why.
    if (!listed) return void await answer({ declined: `${plugin}'s panel ${panel} isn't available in this project: the plugin may be off here, or the panel hidden by its \`when\`.` }).catch(() => {});
    if (listed.version !== version) return void await answer({ declined: `${plugin} is now ${listed.version} in this project; the call was for ${version}. Try again.` }).catch(() => {});
    // Claimed before the page hears of it, so only one window runs it, and the page's changes are the call's from the start.
    if (!await answer({ started: true }).catch(() => false)) return;
    const controller = new AbortController();
    pageToolCalls.set(request, controller);
    let outcome: { result: unknown } | { error: string };
    try {
      revealPanel(id);
      const host = await waitFor(() => pageToolHosts.get(id), Date.now() + PAGE_TOOL_LOAD_MS);
      if (!host) throw new Error(`${plugin}'s panel ${panel} didn't load in time.`);
      const result = await host.call(tool, input, {
        onAccepted: () => {},
        onProgress: (message) => void answer({ progress: message }).catch(() => {}),
      }, controller.signal);
      const json = JSON.stringify(result ?? null);
      if (json === undefined) throw new Error(`${plugin}'s ${tool} returned something that isn't JSON`);
      outcome = json.length > PAGE_TOOL_RESULT_MAX_CHARS
        ? { error: `${plugin}'s ${tool} returned ${json.length.toLocaleString("en")} characters of JSON; a page tool's result is at most ${PAGE_TOOL_RESULT_MAX_CHARS.toLocaleString("en")}.` }
        : { result: JSON.parse(json) as unknown };
    } catch (cause) {
      outcome = { error: cause instanceof TypeError ? `${plugin}'s ${tool} returned something that isn't JSON` : errorMessage(cause) };
    } finally {
      pageToolCalls.delete(request);
    }
    // The caller gave up, so nothing waits for the answer.
    if (controller.signal.aborted) return;
    try {
      await answer(outcome);
    } catch (cause) {
      // Said rather than left to time out, such as for an answer the daemon refused.
      await answer({ error: `${plugin}'s ${tool} answered, but its answer couldn't be delivered: ${errorMessage(cause)}` }).catch(() => {});
    }
  };
  const waitingPrompt = useRef<string | undefined>(undefined);
  const makingPlugin = useRef(false);
  useEffect(() => {
    const text = waitingPrompt.current;
    if (!text || !state.conversation) return;
    waitingPrompt.current = undefined;
    composerDrafts.get({ projectId, conversationId: state.conversation.id }).insertPrompt(text);
  }, [state.conversation?.id]);

  // The command menu shows this project's panels and applies its layouts.
  useCommands(() => offered.length ? [
    ...listed.map((id): Command => {
      const { title, icon: Icon } = panelInfo(id);
      return { id: `panel-${id}`, group: t("commandMenu.panels"), label: t("commandMenu.showPanel", { panel: title }), keywords: id, icon: <Icon size={16} />, run: () => revealPanel(id) };
    }),
    ...presetsFor(offered).map((preset): Command => ({
      id: `layout-${preset}`, group: t("commandMenu.panels"), label: t("commandMenu.layout", { preset: t(`panels.preset.${preset}`) }), keywords: `layout ${preset}`, icon: <LayoutGrid size="md" />,
      run: () => changeLayout(presetLayout(preset, offered, homes, onRequest)),
    })),
    // Plugins' layouts, which open the panels they need.
    ...commandsForSlot(plugins.commands, "project.layout", plugins.when).map((command): Command => ({
      id: `plugin-layout-${command.id}`, group: t("commandMenu.panels"), label: command.title, keywords: `layout ${command.plugin}`, icon: <LayoutGrid size="md" />,
      run: () => void runProjectPluginCommand(command),
    })),
  ] : []);
  const codingVisible = new Set(visible.flatMap((id): CodingView[] => id === "game" ? ["preview"] : id === "design" || id === "canvas" || id === "code" || id === "assets" ? [id] : []));
  const pluginComposerCommands = useMemo(() => ({
    slash: slashCommands(plugins.commands, plugins.when),
    add: commandsForSlot(plugins.commands, "composer.add", plugins.when),
  }), [plugins.commands, plugins.when]);
  const saveCurrentDesign = useCallback(async () => { await saveDesign.current?.(); }, []);
  const handleRemoveContext = useCallback((key: string) => {
    if (key === designChipKey) setDismissedDesign(key);
    else if (shownPanelContexts.some((item) => item.key === key)) setDismissedPanelContexts((current) => new Set(current).add(key));
    else if (previewPicks.some((item) => item.key === key)) setPreviewPicks((current) => current.filter((item) => item.key !== key));
  }, [designChipKey, shownPanelContexts, previewPicks]);
  const handleConsumePreviewPicks = useCallback((picks: Array<{ key: string; context: PromptContext }>) => {
    setPreviewPicks((current) => current.filter((item) => !picks.includes(item)));
  }, []);

  const firstStalled: string | undefined = [...stalledConversations.keys()][0];
  const chatTabStatus = (id: string): PanelDef["status"] => {
    const pane = state.openConversations[id];
    const turn = pane?.turns.findLast((item) => item.status === "inProgress");
    const waiting = Boolean(turn?.items.some((item) => (
      (item.type === "approvalRequest" && item.status === "inProgress")
      || (item.type === "userInputRequest" && item.status === "inProgress" && item.blocking !== false)
    ))) || attentionLookup(id) === "waiting";
    if (waiting) return "waiting";
    if (stalledConversations.has(id)) return "stalled";
    if (activeConversationIds.has(id)) return "running";
    if (attentionLookup(id) === "unread") return "unread";
    return undefined;
  };

  const chatTabTitle = (id: string): string => {
    const summary = state.openConversations[id]?.conversation ?? conversations.find((item) => item.id === id);
    const title = summary?.title;
    return !title || title === "New conversation" ? t("conversations.untitled") : title;
  };

  const panelDefs: PanelDef[] = !project
    ? [{ id: "chat", title: panelTitle("chat"), icon: <ChatSquare size="sm" />, home: "left", content: <PanelMount nodes={nodes.chat} /> }]
    : [
        ...(chatTabsState.tabs.length
          ? chatTabsState.tabs.map((tab): PanelDef => {
              const id = chatPanelId(tab.conversationId);
              const target = getChatNodes(tab.conversationId);
              return {
                id,
                title: chatTabTitle(tab.conversationId),
                icon: <ChatSquare size="sm" />,
                status: chatTabStatus(tab.conversationId),
                home: tab.area ?? "left",
                content: <PanelMount nodes={target} />,
              };
            })
          : [{
              id: "chat",
              title: panelTitle("chat"),
              icon: <ChatSquare size="sm" />,
              home: "left" as const,
              content: <PanelMount nodes={nodes.chat} />,
            }]),
        ...listed.filter((id) => id !== "chat").map((id): PanelDef => {
          const { title, icon: Icon, source } = panelInfo(id);
          const target = pluginPanels.has(id) ? pluginNodes.get(id) : nodes[id as WorkspacePanel];
          return {
            id,
            title,
            icon: <Icon size={14} />,
            home: homeOf(id, homes),
            ...(source ? { source } : {}),
            content: target ? <PanelMount nodes={target} /> : null,
          };
        }),
      ];

  const renderedChatIds = chatTabsState.tabs.length
    ? chatTabsState.tabs.map((tab) => tab.conversationId)
    : conversation?.id ? [conversation.id] : [];

  const resetWorkspaceLayout = useCallback(() => {
    const { offered, homes } = latestLayout.current;
    const focusedId = focusedConversationRef.current;
    updateChatTabs((prev) => ({
      tabs: prev.tabs.map(({ conversationId }) => ({ conversationId })),
      ...(focusedId ? { activeByArea: { left: focusedId } } : {}),
    }));
    changeLayout(presetLayout("default", offered, homes, onRequest));
  }, [onRequest, updateChatTabs]);

  const unfinishedBannerNode = unfinishedRestore ? (
    <UnfinishedRestoreBanner
      projectId={projectId}
      disabled={agentBusy || state.connection !== "open"}
      workspaceRevision={workspaceRevision}
      onClose={() => setUnfinishedRestore(false)}
    />
  ) : null;

  // After every hook, so a project that fails to load renders the same hooks.
  if (state.phase === "fatal") {
    return <FatalState message={state.notice ?? t("projectShell.runtimeUnreachable")} onHome={onHome} homeLabel={homeLabel} />;
  }
  const railConversations: RailConversations = {
    items: conversations,
    current: conversation?.id,
    onOpen: (id) => void openChatTab(id),
    onNew: () => void newConversation(),
  };

  return (
    <PluginSlotsContext.Provider value={pluginSlots}>
    {pluginLink ? <Dialog open title={t("pluginCommands.openLinkTitle")} onClose={() => setPluginLink(undefined)} footer={<>
      <Button variant="ghost" onClick={() => setPluginLink(undefined)}>{t("common.cancel")}</Button>
      <Button variant="primary" onClick={() => { openExternalLink(pluginLink.url.href); setPluginLink(undefined); }}>{t("pluginCommands.openLink")}</Button>
    </>}>
      {pluginLink.message ? <p>{pluginLink.message}</p> : null}
      <p>{t("pluginCommands.openLinkHint", { host: pluginLink.url.host })}</p>
    </Dialog> : null}
    {pluginConfirm ? <Dialog open size="sm" title={pluginConfirm.request.title} onClose={() => answerPluginConfirm(false)} footer={<>
      <Button variant="ghost" onClick={() => answerPluginConfirm(false)}>{t("common.cancel")}</Button>
      <Button variant="primary" onClick={() => answerPluginConfirm(true)}>{pluginConfirm.request.confirmLabel ?? t("pluginCommands.confirm")}</Button>
    </>}>
      {pluginConfirm.request.message ? <p className="plugin-confirm-message">{pluginConfirm.request.message}</p> : null}
      <p className="plugin-confirm-source">{t("pluginCommands.askedBy", { plugin: pluginConfirm.plugin })}</p>
    </Dialog> : null}
    {pluginLog ? <PluginLogDialog plugin={pluginLog} displayName={pluginLog} onClose={() => setPluginLog(undefined)}
      onChanged={() => setCapabilitiesRevision((value) => value + 1)} /> : null}
    {project && settingsTab ? <ProjectSettings project={project} initialTab={settingsTab} workspaceTab={workspaceSettingsTab} workspaceRef={setSettingsNode} busy={settingsBusy}
      onRename={(name) => void renameTo(name)} onClose={closeSettings} /> : null}
    {project ? <ProjectPluginsSheet projectId={project.id} open={pluginsOpen} busy={agentBusy} onClose={() => setPluginsOpen(false)} onChanged={() => setCapabilitiesRevision((value) => value + 1)}
      onUndone={() => setWorkspaceRevision((value) => value + 1)} onOpenPlugins={() => onNavigate("plugins")} onNewPanel={() => setNewPanelOpen(true)} /> : null}
    {project ? <NewProjectPanelDialog projectId={project.id} open={newPanelOpen} busy={agentBusy} onClose={() => setNewPanelOpen(false)} onCreated={(made) => {
      setMadePanel({ projectId: project.id, panel: pluginPanelId({ plugin: made.id, id: made.panel }) });
      setCapabilitiesRevision((value) => value + 1);
      requestPrompt(made.prompt);
    }} /> : null}
    <ProjectFrame
      rail={workspace ? workspace.rail(railConversations) : <ProjectRail projectId={projectId} project={project} onNavigate={onNavigate} onLeave={leave} conversations={railConversations} />}
      top={workspace ? <span className="project-top-slot" ref={setWorkspaceTop} /> : <ProjectTop name={project?.name ?? ""} menu={projectMenu}>
        {firstStalled ? (
          <button type="button" className="project-agents-pill" onClick={() => void openChatTab(firstStalled)}>
            <span className="dock-tab-status is-stalled" aria-hidden="true" />
            <span>{t("projectShell.agentsStalled", { count: stalledConversations.size })}</span>
          </button>
        ) : activeConversationIds.size > 1 ? (
          <span className="project-agents-pill" role="status">
            <span className="dock-tab-status is-running" aria-hidden="true" />
            <span>{t("projectShell.agentsRunning", { count: activeConversationIds.size })}</span>
          </span>
        ) : null}
        {project ? <PluginPanelToolbar commands={commandsForSlot(plugins.commands, "project.toolbar", plugins.when)} onRun={runProjectPluginCommand} /> : null}
        {/* Play stays in place from every view. A Web preview fills the slot
            with Play in its own window; an external preview can only be shown. */}
        {project && offered.includes("game") && !gameAddable ? previewSupported ? <span className="project-top-play" ref={setPlaySlot} />
          : <IconButton size="sm" label={t("workspace.play")} onClick={() => revealPanel("game")}><Play size="sm" /></IconButton> : null}
        {project && publishButton ? <DropdownMenu placement="bottom-end" items={[
          ...(publishButton.builtIn ? [
            { label: t("workspace.publishToCommunity"), icon: <UsersGroupRounded size="sm" />, disabled: exporting === "web", onSelect: () => setPublishDialog({ projectId: project.id, status: "open" }) },
            "separator",
            { label: exporting === "web" ? t("workspace.exportingWebBuild") : t("workspace.exportWebBuild"), icon: <Upload size="sm" />, disabled: !!exporting, onSelect: () => void exportFile("web") },
          ] satisfies MenuEntry[] : []),
          // Plugins' ways to publish; one that builds the game waits for an export.
          ...(publishButton.builtIn && publishCommands.length ? ["separator" as const] : []),
          ...publishCommands.map((command): MenuEntry => ({
            label: command.title,
            icon: <Plug size="sm" />,
            disabled: "native" in command.run && command.run.build === "web" && !!exporting,
            // Plugin code shows as publishing until it ends; the rest only opens or fills something.
            onSelect: () => void ("native" in command.run || "tool" in command.run
              ? (setPublishing(true), runProjectPluginCommand(command).finally(() => setPublishing(false)))
              : runProjectPluginCommand(command)),
          })),
        ]} trigger={(props) => (
          <Button {...props} size="sm" variant="primary" icon={publishing || exporting === "web" ? <Spinner size="sm" /> : <Share2 size="sm" />}
            disabled={publishButton.disabled} title={publishButton.label}>{t("workspace.publish")}</Button>
        )} /> : null}
      </ProjectTop>}>
    {expandedLayout || !project ? <PanelLayout
      layout={expandedLayout ?? loadingLayout()}
      onChange={changeLayoutOrAddGame}
      onActivate={focusChatTab}
      onReset={project ? resetWorkspaceLayout : undefined}
      onAddChat={project ? (area) => void newConversation(area) : undefined}
      addChatLabel={t("projectShell.newConversation")}
      panels={panelDefs}
      overlay={project && !chatShown ? <FloatingChat
        key={conversation?.id}
        turnCount={state.turns.length}
        thread={(since) => (
          <ErrorBoundary label={t("errorBoundary.label.conversation")} resetKey={conversation?.id}>
            <AgentTimeline
              turns={state.turns.slice(since)}
              projectId={projectId}
              workspacePath={project.workspacePath}
              onOpenWorkspaceFile={openWorkspaceFile}
              onOpenInBrowser={browserProjectId ? openInBrowserPanel : undefined}
              waitingForInput={Boolean((questionnaire && questionnaire.blocking !== false) || approval)}
              changeControls={turnChanges}
              workspaceRevision={workspaceRevision}
              plugins={capabilities.plugins}
            />
          </ErrorBoundary>
        )}
        running={currentConversationBusy}
        attention={Boolean(approval || questionnaire)}
        onExpand={() => revealPanel("chat")}
        // The pane shown without a conversation is keyed "chat"; conversation ids never are.
        input={getChatInputNode(conversation?.id ?? "chat")}
      /> : undefined}
      empty={project ? <Empty title={t("panels.empty")} action={<Button onClick={() => changeLayout(presetLayout("default", offered, homes, onRequest))}>{t("panels.reset")}</Button>} />
        // While the project loads, its loading state shows only if it takes a moment.
        : <Loading />} /> : null}
    {renderedChatIds.length ? renderedChatIds.map((id) => {
      const pane = state.openConversations[id];
      const isFocused = id === conversation?.id;
      const tabPanelId = chatPanelId(id);
      const isTabVisible = chatTabsState.tabs.length > 0 ? visible.includes(tabPanelId) : chatShown;
      const tabArea = expandedLayout ? areaOf(expandedLayout, tabPanelId) : undefined;
      return (
        <ChatPane
          key={id}
          projectId={projectId}
          project={project}
          pane={pane}
          loading={state.phase === "loading" || !pane}
          nodes={getChatNodes(id)}
          visible={isTabVisible}
          focused={isFocused}
          inputNode={getChatInputNode(id)}
          floating={!chatShown && isFocused}
          connection={state.connection}
          runtimeReady={runtime.status === "ready"}
          conversations={conversations}
          activeConversationIds={activeConversationIds}
          stalledConversations={stalledConversations}
          projectBusy={agentBusy}
          publishing={publishing}
          restoring={restoring}
          unfinishedRestore={unfinishedRestore}
          unfinishedRestoreBanner={unfinishedBannerNode}
          sendingInitialPrompt={sendingInitialPrompt}
          initialPromptReturned={initialPromptReturned}
          onClearInitialPromptReturned={() => setInitialPromptReturned(undefined)}
          workspaceRevision={workspaceRevision}
          capabilities={capabilities}
          workspacePlaceholder={workspace?.placeholder}
          isPluginWorkspace={Boolean(workspace)}
          initialDraft={id === conversationId ? initialDraft : undefined}
          onInitialDraftHandled={onInitialDraftHandled}
          chatContexts={chatContexts}
          currentDesignContext={currentDesignContext}
          previewPicks={previewPicks}
          shownPanelContexts={shownPanelContexts}
          onRemoveContext={handleRemoveContext}
          onConsumePreviewPicks={handleConsumePreviewPicks}
          pluginCommands={pluginComposerCommands}
          onTurnOnPlugin={turnOnMentionedPlugin}
          onPluginCommand={runProjectPluginCommand}
          onSaveDesign={saveCurrentDesign}
          onWorkspaceChanged={() => setWorkspaceRevision((value) => value + 1)}
          onSetRestoring={setRestoring}
          onSetUnfinishedRestore={setUnfinishedRestore}
          onRevealSetupPanel={revealSetupPanel}
          onOpenWorkspaceFile={project ? openWorkspaceFile : undefined}
          onOpenInBrowser={browserProjectId ? openInBrowserPanel : undefined}
          onAddToChat={addToChat}
          onSelectConversation={(targetId) => void openChatTab(targetId, tabArea)}
          onNewConversation={() => void newConversation(tabArea)}
          creatingConversation={creatingConversation}
          onBranchCreated={(createdId) => {
            onOpenConversation(createdId);
            void listConversations(projectId).then(setConversations).catch(() => {});
          }}
          onRenameConversation={rename}
          onArchiveConversation={archive}
          onUnarchiveConversation={unarchive}
          onOpenPublish={project ? () => setPublishDialog({ projectId: project.id, status: "open" }) : undefined}
          projectNotice={state.notice}
          dispatch={dispatch}
        />
      );
    }) : (
      <ChatPane
        projectId={projectId}
        project={project}
        loading={state.phase === "loading"}
        nodes={nodes.chat}
        visible={chatShown}
        focused
        inputNode={getChatInputNode("chat")}
        floating={!chatShown}
        connection={state.connection}
        runtimeReady={runtime.status === "ready"}
        conversations={conversations}
        activeConversationIds={activeConversationIds}
        stalledConversations={stalledConversations}
        projectBusy={agentBusy}
        publishing={publishing}
        restoring={restoring}
        unfinishedRestore={unfinishedRestore}
        unfinishedRestoreBanner={unfinishedBannerNode}
        sendingInitialPrompt={sendingInitialPrompt}
        initialPromptReturned={initialPromptReturned}
        onClearInitialPromptReturned={() => setInitialPromptReturned(undefined)}
        workspaceRevision={workspaceRevision}
        capabilities={capabilities}
        workspacePlaceholder={workspace?.placeholder}
        isPluginWorkspace={Boolean(workspace)}
        initialDraft={initialDraft}
        onInitialDraftHandled={onInitialDraftHandled}
        chatContexts={chatContexts}
        currentDesignContext={currentDesignContext}
        previewPicks={previewPicks}
        shownPanelContexts={shownPanelContexts}
        onRemoveContext={handleRemoveContext}
        onConsumePreviewPicks={handleConsumePreviewPicks}
        pluginCommands={pluginComposerCommands}
        onTurnOnPlugin={turnOnMentionedPlugin}
        onPluginCommand={runProjectPluginCommand}
        onSaveDesign={saveCurrentDesign}
        onWorkspaceChanged={() => setWorkspaceRevision((value) => value + 1)}
        onSetRestoring={setRestoring}
        onSetUnfinishedRestore={setUnfinishedRestore}
        onRevealSetupPanel={revealSetupPanel}
        onOpenWorkspaceFile={project ? openWorkspaceFile : undefined}
        onOpenInBrowser={browserProjectId ? openInBrowserPanel : undefined}
        onAddToChat={addToChat}
        onSelectConversation={(targetId) => void openChatTab(targetId)}
        onNewConversation={() => void newConversation()}
        creatingConversation={creatingConversation}
        onBranchCreated={(createdId) => void openChatTab(createdId)}
        onRenameConversation={rename}
        onArchiveConversation={archive}
        onUnarchiveConversation={unarchive}
        onOpenPublish={project ? () => setPublishDialog({ projectId: project.id, status: "open" }) : undefined}
        projectNotice={state.notice}
        dispatch={dispatch}
      />
    )}
      <ErrorBoundary key={`${projectId}:${workspaceEpoch}`} label={t("errorBoundary.label.workspace")} resetKey={project?.id} onHome={onHome} homeLabel={homeLabel}>
      {!project ? null : coding ? (
        <CodingWorkspace
          project={project}
          publishing={publishing}
          workspaceRevision={workspaceRevision}
          gameTuning={gameTuning}
          previewPaused={previewPaused}
          openFileRequest={openFileRequest}
          onPublish={publish}
          publishDialog={publishDialogStatus}
          onClosePublish={() => setPublishDialog(undefined)}
          onRestart={restartPreview}
          onStop={async () => {
            try { await stopPreview(project.id); } catch (cause) { dispatch({ type: "notice", message: errorMessage(cause) }); }
          }}
          onAskAgent={requestPrompt}
          onDesignSaveReady={registerDesignSave}
          onDesignContextChange={setDesignContext}
          onProjectUpdated={(updated) => dispatch({ type: "project-updated", project: updated })}
          onGameRenamed={(renamed) => dispatch({ type: "game-renamed", projectId: project.id, renamed })}
          referencedDocument={referencedDocument}
          onReferenceDocument={referenceDocument}
          onQuoteDocument={quoteDocument}
          pickingClient={pickingClient}
          onPickingChange={setPickingClient}
          sketchingClient={sketchingClient}
          onSketchingChange={setSketchingClient}
          notesRevision={notesRevision}
          agentPanelsRevision={agentPanelsRevision}
          agentPanelMessage={agentPanelMessage}
          onSendNotes={sendNotesToChat}
          previewDevices={plugins.previewDevices}
          settingsSlot={settingsSlot}
          onOpenSettings={() => setSettingsTab("workspace")}
          previewFilters={plugins.previewFilters}
          inputMaps={plugins.inputMaps}
          panels={{
            nodes: { preview: nodes.game, design: nodes.design, canvas: nodes.canvas, code: nodes.code, assets: nodes.assets },
            visible: codingVisible,
            onShow: (view) => revealPanel(view === "preview" ? "game" : view),
            play: playSlot,
          }}
        />
      ) : canvasOnly ? createPortal(<ErrorBoundary label={panelTitle("canvas")} resetKey={project.id}><Suspense fallback={<Loading />}><CanvasWorkspace
        project={project}
        onProjectUpdated={(updated) => dispatch({ type: "project-updated", project: updated })}
        onSaveReady={registerDesignSave}
        onContextChange={setDesignContext}
        headerActionsTarget={nodes.canvas.toolbar}
      /></Suspense></ErrorBoundary>, nodes.canvas.body) : null}
      {project ? [...pluginNodes].flatMap(([id, target]) => {
        const panel = pluginPanels.get(id);
        return panel ? [createPortal(pluginPanelContent(panel, visible.includes(id)), target.body, id), createPortal(<PanelTools from={target.toolbar}>{pluginPanelToolbar(panel)}</PanelTools>, target.toolbar, `${id}:toolbar`)] : [];
      }) : null}
      {project && browserOpenedIn === project.id && window.ohMyGameDesktop?.browser ? createPortal(<ErrorBoundary label={panelTitle("browser")} resetKey={project.id}>
        <BrowserPanel key={project.id} bridge={window.ohMyGameDesktop.browser} projectId={project.id} visible={visible.includes("browser")} pluginsRevision={capabilitiesRevision} openRequests={browserOpenRequests.filter((request) => request.projectId === project.id)} onOpened={(opened) => setBrowserOpenRequests((requests) => requests.filter((request) => request !== opened))} />
      </ErrorBoundary>, nodes.browser.body) : null}
      {project && offered.includes("sounds") ? createPortal(<ErrorBoundary label={panelTitle("sounds")} resetKey={project.id}>
        <SoundLibraryPanel
          key={project.id}
          projectId={project.id}
          revision={workspaceRevision}
          visible={visible.includes("sounds")}
          onOpenInCode={openWorkspaceFile}
          onAskAgent={requestPrompt}
        />
      </ErrorBoundary>, nodes.sounds.body) : null}
      {project && workspace && workspaceTop ? workspace.render({
        busy: agentBusy, revision: workspaceRevision, ask: requestPrompt, openFile: openWorkspaceFile, top: workspaceTop, panel: nodes.plugin,
      }) : null}
      {project && codeBeside && visible.includes("code") ? createPortal(<main className="canvas-code-view" aria-label={panelTitle("code")}>
        <ErrorBoundary label={panelTitle("code")} resetKey={project.id}>
          <WorkspaceCodeView projectId={project.id} revision={workspaceRevision + canvasCodeRevision} openFileRequest={openFileRequest} />
        </ErrorBoundary>
      </main>, nodes.code.body) : null}
      </ErrorBoundary>
    </ProjectFrame>
    </PluginSlotsContext.Provider>
  );
}

/**
 * Offers to take back a restore or an undo that was cut off. Taking it back
 * restores files too, so it first lists what it does to them and asks.
 */
function UnfinishedRestoreBanner({ projectId, disabled, workspaceRevision, onClose }: {
  projectId: string;
  disabled: boolean;
  workspaceRevision: number;
  /** Nothing is left to offer, or the user put the offer aside. */
  onClose: () => void;
}) {
  const [changes, setChanges] = useState<CheckpointChangeItem[]>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  // The list holds for the files as they stood when it was read, so the user is asked again once they changed.
  useEffect(() => { setChanges(undefined); }, [workspaceRevision]);

  async function attempt(request: () => Promise<void>): Promise<void> {
    if (busy) return;
    setBusy(true);
    setError(undefined);
    try {
      await request();
    } catch (cause) {
      // Nothing is unfinished any more: a later restore or undo ran to its end.
      if (cause instanceof ApiError && cause.status === 404) return onClose();
      setChanges(undefined);
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="unfinished-restore" role="status">
      <p>{t("checkpoints.unfinished.interrupted")}</p>
      {error ? <p className="unfinished-restore-error" role="alert">{error}</p> : null}
      {changes?.length === 0 ? <>
        <p>{t("checkpoints.unfinished.alreadyBack")}</p>
        <div className="unfinished-restore-actions">
          <Button size="sm" variant="primary" disabled={busy || disabled} onClick={() => void attempt(async () => { await restoreUnfinished(projectId); onClose(); })}>{t("checkpoints.unfinished.ok")}</Button>
        </div>
      </> : changes ? <>
        <p>{t("checkpoints.unfinished.willPutBack", { count: changes.length })}</p>
        <ul className="unfinished-restore-files">
          {changes.slice(0, NAMED_UNFINISHED_FILES).map((change) => <li key={change.path}><span>{t(`checkpoints.unfinished.kind.${change.kind}`)}</span>{change.path}</li>)}
          {changes.length > NAMED_UNFINISHED_FILES ? <li>{t("checkpoints.andMore", { count: changes.length - NAMED_UNFINISHED_FILES })}</li> : null}
        </ul>
        <div className="unfinished-restore-actions">
          <Button size="sm" variant="primary" disabled={busy || disabled} onClick={() => void attempt(async () => { await restoreUnfinished(projectId); onClose(); })}>{t("checkpoints.unfinished.putBack", { count: changes.length })}</Button>
          <Button size="sm" variant="ghost" disabled={busy} onClick={onClose}>{t("checkpoints.unfinished.notNow")}</Button>
        </div>
      </> : <div className="unfinished-restore-actions"><Button size="sm" variant="primary" disabled={busy || disabled} onClick={() => void attempt(async () => setChanges(await getUnfinishedChanges(projectId)))}>{t("checkpoints.unfinished.putFilesBack")}</Button></div>}
    </div>
  );
}

function FatalState({ message, onHome, homeLabel }: { message: string; onHome: () => void; homeLabel: string }) {
  return (
    <main className="fatal-state">
      <Empty fill tone="error" icon={<TriangleAlert size="md" />} title={t("projectShell.unavailable")} description={message} action={<>
        <Button variant="primary" icon={<ArrowLeft size="sm" />} onClick={onHome}>{homeLabel}</Button>
        <Button icon={<RefreshCw size="sm" />} onClick={() => window.location.reload()}>{t("common.reload")}</Button>
      </>} />
    </main>
  );
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function openExternalLink(url: string): void {
  const external = window.ohMyGameDesktop?.openExternal;
  if (external) void external(url).catch(() => undefined);
  else window.open(url, "_blank", "noopener,noreferrer");
}

/** Whether a restore or an undo failed part way and could not take back what it had already changed. */
function leftUnfinished(error: unknown): boolean {
  return error instanceof ApiError && (error.code === "CHECKPOINT_INCOMPLETE" || error.code === "workspace_recovery");
}

/** Two batches of changed files as one, with no more paths than one event carries. */
export function mergeFileChanges(
  earlier: { paths: string[]; truncated?: boolean } | undefined,
  later: { paths: string[]; truncated?: boolean },
): { paths: string[]; truncated?: boolean } {
  if (!earlier) return { ...later };
  const all = [...new Set([...earlier.paths, ...later.paths])].sort();
  const truncated = earlier.truncated || later.truncated || all.length > HOOK_FILES_MAX;
  return { paths: all.slice(0, HOOK_FILES_MAX), ...(truncated ? { truncated: true } : {}) };
}
