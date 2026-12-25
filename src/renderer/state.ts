import { publicationOf, withRename, type GameRename } from "../shared/publish-v1.js";
import type { ConversationAgentSettings, ConversationAgentState, ConversationDetail, ConversationSummary, PendingPrompt, ProjectState, PublicationState, PromptContextLabel, ScheduledMessage, RuntimeEvent, ThreadItem, Turn, TurnStatus } from "../shared/contracts.js";
import { finalizeTurnItems } from "../shared/turns.js";

export type ConnectionStatus = "connecting" | "open" | "reconnecting";

export interface ConversationPaneState {
  conversation: ConversationSummary;
  agent: ConversationAgentState;
  settings: ConversationAgentSettings;
  turns: Turn[];
  pendingPrompts: PendingPrompt[];
  scheduledMessages: ScheduledMessage[];
  lastEventId: number;
  eventEpoch?: string;
}

export interface RendererState {
  phase: "loading" | "ready" | "fatal";
  connection: ConnectionStatus;
  project?: ProjectState;
  conversation?: ConversationSummary;
  agent: ConversationAgentState;
  settings: ConversationAgentSettings;
  turns: Turn[];
  pendingPrompts: PendingPrompt[];
  scheduledMessages: ScheduledMessage[];
  /** Every open chat tab's live state, keyed by conversationId. */
  openConversations: Record<string, ConversationPaneState>;
  lastEventId: number;
  eventEpoch?: string;
  notice?: string;
}

export type RendererAction =
  | { type: "initialized"; project: ProjectState; detail: ConversationDetail }
  | { type: "project-updated"; project: ProjectState }
  | { type: "publication-updated"; projectId: string; publication: PublicationState }
  | { type: "game-renamed"; projectId: string; renamed: GameRename }
  | { type: "conversation-loaded"; detail: ConversationDetail }
  | { type: "conversation-tab-loaded"; detail: ConversationDetail; focus?: boolean }
  | { type: "conversation-tab-focused"; conversationId: string }
  | { type: "conversation-tab-closed"; conversationId: string; nextConversationId?: string }
  | { type: "runtime-event"; event: RuntimeEvent }
  /** With a conversation ID, applies only to that conversation. */
  | { type: "conversation-settings"; settings: ConversationAgentSettings; conversationId?: string }
  | { type: "connection"; status: ConnectionStatus }
  | { type: "notice"; message?: string }
  | { type: "fatal"; message: string };

export const initialRendererState: RendererState = {
  phase: "loading",
  connection: "connecting",
  agent: { status: "idle" },
  settings: {},
  turns: [],
  pendingPrompts: [],
  scheduledMessages: [],
  openConversations: {},
  lastEventId: 0,
};

function paneFromDetail(detail: ConversationDetail): ConversationPaneState {
  const pending = detail.pendingPrompts ?? [];
  const steering = pending.filter((item) => item.steering);
  return {
    conversation: detail.conversation,
    agent: detail.agent,
    settings: detail.settings ?? {},
    turns: appendSteeringTurns(detail.turns ?? [], detail.conversation.id, steering),
    pendingPrompts: pending.filter((item) => !item.steering),
    scheduledMessages: detail.scheduledMessages ?? [],
    lastEventId: detail.cursor ?? 0,
    eventEpoch: detail.eventEpoch,
  };
}

function withFocusedPane(state: RendererState, pane: ConversationPaneState | undefined, resetLastEventId = false): RendererState {
  if (!pane) return state;
  return {
    ...state,
    conversation: pane.conversation,
    agent: pane.agent,
    settings: pane.settings,
    turns: pane.turns,
    pendingPrompts: pane.pendingPrompts,
    scheduledMessages: pane.scheduledMessages,
    ...(resetLastEventId ? { lastEventId: pane.lastEventId, eventEpoch: pane.eventEpoch } : {}),
  };
}

export function rendererReducer(state: RendererState, action: RendererAction): RendererState {
  if (action.type === "conversation-loaded" || action.type === "initialized") {
    const pane = paneFromDetail(action.detail);
    const openConversations = action.type === "initialized"
      ? { [pane.conversation.id]: pane }
      : { ...state.openConversations, [pane.conversation.id]: pane };
    const next: RendererState = {
      ...state,
      phase: "ready",
      ...(action.type === "initialized" ? { project: action.project } : {}),
      openConversations,
      notice: undefined,
    };
    return withFocusedPane(next, pane, true);
  }
  if (action.type === "conversation-tab-loaded") {
    const pane = paneFromDetail(action.detail);
    const openConversations = { ...state.openConversations, [pane.conversation.id]: pane };
    const shouldFocus = action.focus === true || !state.conversation || state.conversation.id === pane.conversation.id;
    const next: RendererState = {
      ...state,
      phase: "ready",
      openConversations,
      ...(state.lastEventId === 0 ? { lastEventId: pane.lastEventId, eventEpoch: pane.eventEpoch } : {}),
      ...(shouldFocus ? { notice: undefined } : {}),
    };
    return shouldFocus ? withFocusedPane(next, pane, false) : next;
  }
  if (action.type === "conversation-tab-focused") {
    const pane = state.openConversations[action.conversationId];
    return pane ? withFocusedPane({ ...state, notice: undefined }, pane, false) : state;
  }
  if (action.type === "conversation-tab-closed") {
    if (!(action.conversationId in state.openConversations)) return state;
    const openConversations = { ...state.openConversations };
    delete openConversations[action.conversationId];
    const next: RendererState = { ...state, openConversations };
    if (state.conversation?.id === action.conversationId && action.nextConversationId) {
      const fallback = openConversations[action.nextConversationId];
      if (fallback) return withFocusedPane(next, fallback, false);
    }
    return next;
  }
  if (action.type === "project-updated") return { ...state, project: action.project };
  if (action.type === "publication-updated") return state.project?.id === action.projectId
    ? { ...state, project: { ...state.project, publication: action.publication } }
    : state;
  if (action.type === "game-renamed") return state.project?.id === action.projectId && state.project.publication
    ? { ...state, project: { ...state.project, publication: withRename(state.project.publication, action.renamed) } }
    : state;
  if (action.type === "connection") return { ...state, connection: action.status };
  if (action.type === "conversation-settings") {
    const targetId = action.conversationId ?? state.conversation?.id;
    const existingPane = targetId ? state.openConversations[targetId] : undefined;
    const openConversations = targetId && existingPane
      ? { ...state.openConversations, [targetId]: { ...existingPane, settings: action.settings } }
      : state.openConversations;
    const matchesFocused = !action.conversationId || action.conversationId === state.conversation?.id;
    return {
      ...state,
      openConversations,
      ...(matchesFocused ? { settings: action.settings } : {}),
    };
  }
  if (action.type === "notice") return { ...state, notice: action.message };
  if (action.type === "fatal") return { ...state, phase: "fatal", notice: action.message };
  return reduceRuntimeEvent(state, action.event);
}

const CONVERSATION_SCOPED_EVENTS = new Set<string>([
  "scheduled.changed",
  "conversation.model.changed",
  "conversation.settings.changed",
  "checkpoint.created",
  "checkpoint.completed",
  "workspace.undone",
  "workspace.reapplied",
]);

function isConversationScopedEvent(type: string): boolean {
  return type.startsWith("agent.") || type.startsWith("item.") || type.startsWith("prompt.") || CONVERSATION_SCOPED_EVENTS.has(type);
}

export function reduceRuntimeEvent(state: RendererState, event: RuntimeEvent): RendererState {
  const staleForProject = event.id <= state.lastEventId;
  const focusedId = state.conversation?.id;
  // Keep top-level overrides (e.g. test fixtures spreading `{ ...initialized(), turns }`) aligned with the focused pane.
  let openConversations = state.openConversations;
  if (focusedId && openConversations[focusedId]) {
    const existing = openConversations[focusedId];
    if (
      existing.turns !== state.turns ||
      existing.agent !== state.agent ||
      existing.settings !== state.settings ||
      existing.pendingPrompts !== state.pendingPrompts ||
      existing.scheduledMessages !== state.scheduledMessages
    ) {
      openConversations = {
        ...openConversations,
        [focusedId]: {
          ...existing,
          conversation: state.conversation!,
          agent: state.agent,
          settings: state.settings,
          turns: state.turns,
          pendingPrompts: state.pendingPrompts,
          scheduledMessages: state.scheduledMessages,
          lastEventId: state.lastEventId,
          eventEpoch: state.eventEpoch,
        },
      };
    }
  }
  const openIds = Object.keys(openConversations);
  const hasUnseenPane = openIds.some((id) => event.id > openConversations[id]!.lastEventId);
  if (staleForProject && !hasUnseenPane) return state;

  let openChanged = openConversations !== state.openConversations;
  if (isConversationScopedEvent(event.type)) {
    const targetId = event.conversationId;
    const pane = targetId ? openConversations[targetId] : undefined;
    if (pane && event.id > pane.lastEventId) {
      const updated = reduceConversationPaneEvent(pane, event);
      if (updated !== pane) {
        openConversations = { ...openConversations, [targetId!]: updated };
        openChanged = true;
      }
    }
  } else if (event.type === "conversation.renamed" || event.type === "history.cleared") {
    for (const id of openIds) {
      const pane = openConversations[id]!;
      if (event.id <= pane.lastEventId) continue;
      const updated = reduceConversationPaneEvent(pane, event);
      if (updated !== pane) {
        if (!openChanged) openConversations = { ...openConversations };
        openConversations[id] = updated;
        openChanged = true;
      }
    }
  }

  let next: RendererState = {
    ...state,
    ...(openChanged ? { openConversations } : {}),
    ...(!staleForProject ? { lastEventId: event.id, notice: undefined } : {}),
  };

  if (!staleForProject) {
    const project = next.project;
    if (event.type === "project.renamed" || event.type === "project.updated") {
      if (project?.id === event.data.project.id) next = { ...next, project: event.data.project };
    } else if (event.type === "preview.updated") {
      if (project) next = { ...next, project: { ...project, preview: event.data.preview } };
    } else if (event.type === "publish.completed") {
      if (project) next = { ...next, project: { ...project, publication: publicationOf(event.data.game) } };
    } else if (event.type === "publish.error") {
      next = { ...next, notice: event.data.error };
    }
  }

  const nextFocusedId = next.conversation?.id;
  if (nextFocusedId && next.openConversations[nextFocusedId]) {
    const focused = next.openConversations[nextFocusedId];
    if (
      focused.conversation !== next.conversation ||
      focused.agent !== next.agent ||
      focused.settings !== next.settings ||
      focused.turns !== next.turns ||
      focused.pendingPrompts !== next.pendingPrompts ||
      focused.scheduledMessages !== next.scheduledMessages
    ) {
      next = withFocusedPane(next, focused, false);
    }
  } else if (nextFocusedId && !staleForProject) {
    // Fallback for tests or callers constructing RendererState without openConversations populated.
    const synthetic: ConversationPaneState = {
      conversation: next.conversation!,
      agent: next.agent,
      settings: next.settings,
      turns: next.turns,
      pendingPrompts: next.pendingPrompts,
      scheduledMessages: next.scheduledMessages,
      lastEventId: state.lastEventId,
      eventEpoch: next.eventEpoch,
    };
    const updated = reduceConversationPaneEvent(synthetic, event);
    if (updated !== synthetic) next = withFocusedPane(next, updated, false);
  }

  return next;
}

export function reduceConversationPaneEvent(pane: ConversationPaneState, event: RuntimeEvent): ConversationPaneState {
  const next: ConversationPaneState = { ...pane, lastEventId: event.id };
  const conversation = pane.conversation;
  if (isConversationScopedEvent(event.type) && event.conversationId !== conversation.id) return next;

  switch (event.type) {
    case "conversation.renamed":
      return conversation.id === event.data.conversation.id
        ? { ...next, conversation: event.data.conversation }
        : next;
    case "conversation.settings.changed":
      return { ...next, settings: event.data.settings };
    case "conversation.model.changed":
      return {
        ...next,
        turns: [...pane.turns, {
          id: event.data.item.turnId,
          conversationId: conversation.id,
          status: "completed",
          items: [{ ...event.data.item, timestamp: eventTime(event) }],
        }],
      };
    case "checkpoint.created":
      return {
        ...next,
        turns: pane.turns.map((turn) => turn.id !== event.turnId ? turn : {
          ...turn,
          items: turn.items.map((item) => item.type === "userMessage" ? { ...item, checkpointId: event.data.checkpointId } : item),
        }),
      };
    case "checkpoint.completed": {
      // Found by its checkpoint: a reloaded conversation has other turn ids than the run that reports this.
      const ended = (item: ThreadItem) => item.type === "userMessage" && item.checkpointId === event.data.checkpointId;
      return {
        ...next,
        turns: pane.turns.map((turn) => turn.items.some(ended)
          ? {
              ...turn,
              items: turn.items.map((item) => ended(item)
                ? {
                    ...item,
                    changes: {
                      files: event.data.files,
                      ...(event.data.items ? { items: event.data.items } : {}),
                      ...(event.data.concurrent ? { concurrent: true } : {}),
                      ...(event.data.concurrentWith ? { concurrentWith: event.data.concurrentWith } : {}),
                    },
                  }
                : item),
            }
          : turn),
      };
    }
    case "workspace.undone":
    case "workspace.reapplied": {
      // Marked here and not by reading the conversation again, which would drop a turn that started in the meantime.
      const { checkpointId, kept } = event.data;
      const undone = event.data.undone !== false;
      const mark = (item: ThreadItem): ThreadItem => item.type === "userMessage" && item.checkpointId === checkpointId && item.changes
        ? { ...item, changes: { files: item.changes.files, ...(item.changes.items ? { items: item.changes.items } : {}), ...(undone ? { undone: true, ...(kept > 0 ? { kept } : {}) } : {}) } }
        : item;
      return {
        ...next,
        turns: pane.turns.map((turn) => turn.items.some((item) => mark(item) !== item) ? { ...turn, items: turn.items.map(mark) } : turn),
      };
    }
    case "history.cleared": {
      // As the daemon lists the conversation: a turn that began before the clear has no file history left.
      const { before } = event.data;
      const mark = (item: ThreadItem): ThreadItem => item.type === "userMessage" && item.changes && item.timestamp !== undefined && item.timestamp < before
        ? { ...item, changes: { ...item.changes, cleared: true } }
        : item;
      return {
        ...next,
        turns: pane.turns.map((turn) => turn.items.some((item) => mark(item) !== item) ? { ...turn, items: turn.items.map(mark) } : turn),
      };
    }
    case "agent.started": {
      if (!event.turnId) return next;
      const replacementId = event.data.revision === "last-turn"
        ? pane.turns.findLast((turn) => turn.items.some((item) => item.type === "userMessage"))?.id
        : undefined;
      const turn = promptTurn(conversation.id, event.turnId, event.data, "inProgress", eventTime(event));
      const previousTurns = pane.turns.map((item) => item.status === "inProgress" && item.id !== event.turnId
        ? { ...item, status: "completed" as const, items: finalizeTurnItems(item.items, "completed") }
        : item);
      const retainedTurns = previousTurns.filter((item) => item.id !== replacementId);
      const replacesSteeringTurn = retainedTurns.some((item) => item.id === turn.id);
      return {
        ...next,
        agent: { status: "running" },
        pendingPrompts: pane.pendingPrompts.filter((item) => item.turnId !== event.turnId),
        turns: replacesSteeringTurn
          ? retainedTurns.map((item) => item.id === turn.id ? turn : item)
          : [...retainedTurns, turn],
      };
    }
    case "prompt.queued":
      if (!event.turnId) return next;
      return { ...next, pendingPrompts: [...pane.pendingPrompts, { turnId: event.turnId, prompt: event.data.prompt, mentions: event.data.mentions ?? [], references: event.data.references, images: event.data.images ?? [], attachments: event.data.attachments ?? [] }] };
    case "prompt.steered":
      if (!event.turnId) return next;
      return {
        ...next,
        pendingPrompts: pane.pendingPrompts.filter((item) => item.turnId !== event.turnId),
        turns: [
          ...pane.turns.filter((turn) => turn.id !== event.turnId),
          promptTurn(conversation.id, event.turnId, event.data, "completed", eventTime(event), true),
        ],
      };
    case "prompt.removed":
      return {
        ...next,
        pendingPrompts: pane.pendingPrompts.filter((item) => item.turnId !== event.turnId),
        turns: pane.turns.filter((turn) => turn.id !== event.turnId || !turn.steering),
      };
    case "scheduled.changed":
      return { ...next, scheduledMessages: event.data.messages };
    case "item.started":
    case "item.updated": {
      const item = { ...event.data.item, timestamp: eventTime(event) };
      const result = upsertTurnItem(next, conversation.id, item.turnId, item);
      return item.type === "contextCompaction" ? { ...result, agent: { status: "running" } } : result;
    }
    case "item.reasoning.textDelta":
      return updateTurnItem(next, event.data.itemId, (item) => item.type === "reasoning" ? { ...item, text: item.text + event.data.delta } : item);
    case "item.agentMessage.delta":
      return updateTurnItem(next, event.data.itemId, (item) => item.type === "agentMessage" ? { ...item, text: item.text + event.data.delta, timestamp: eventTime(event) } : item);
    case "item.completed": {
      const item = { ...event.data.item, timestamp: eventTime(event) };
      return shouldRemoveCompletedItem(item)
        ? removeTurnItem(next, item.id)
        : upsertTurnItem(next, conversation.id, item.turnId, item);
    }
    case "agent.completed":
      return finishAgent(next, event.turnId, "completed");
    case "agent.cancelled":
      return finishAgent(next, event.turnId, "cancelled");
    case "agent.error":
      return finishAgent(next, event.turnId, "failed", event.data.error);
    default:
      return next;
  }
}

function finishAgent(pane: ConversationPaneState, turnId: string | undefined, status: TurnStatus, error?: string): ConversationPaneState {
  return {
    ...pane,
    turns: turnId ? updateTurn(pane.turns, turnId, (turn) => ({ ...turn, status, items: finalizeTurnItems(turn.items, status) })) : pane.turns,
    agent: status === "failed" ? { status: "error", ...(error ? { error } : {}) } : { status: "idle" },
  };
}

function appendSteeringTurns(turns: Turn[], conversationId: string, prompts: PendingPrompt[]): Turn[] {
  return prompts.reduce((current, prompt) => current.some((turn) => turn.id === prompt.turnId)
    ? current
    : [...current, promptTurn(conversationId, prompt.turnId, prompt, "completed", undefined, true)], turns);
}

function promptTurn(
  conversationId: string,
  turnId: string,
  prompt: Pick<PendingPrompt, "prompt" | "mentions" | "images" | "attachments"> | {
    prompt: string;
    mentions?: PendingPrompt["mentions"];
    images?: PendingPrompt["images"];
    attachments?: PendingPrompt["attachments"];
    contexts?: PromptContextLabel[];
    source?: { plugin: string };
  },
  status: TurnStatus,
  timestamp?: number,
  steering = false,
): Turn {
  const mentions = prompt.mentions ?? [];
  const images = prompt.images ?? [];
  const attachments = prompt.attachments ?? [];
  const contexts = "contexts" in prompt ? prompt.contexts ?? [] : [];
  return {
    id: turnId,
    conversationId,
    status,
    ...(steering ? { steering: true } : {}),
    items: [{
      id: `${turnId}:user`,
      turnId,
      type: "userMessage",
      text: prompt.prompt,
      ...("source" in prompt && prompt.source ? { source: prompt.source } : {}),
      ...(mentions.length ? { mentions } : {}),
      ...(images.length ? { images } : {}),
      ...(attachments.length ? { attachments } : {}),
      ...(contexts.length ? { contexts } : {}),
      ...(timestamp === undefined ? {} : { timestamp }),
    }, ...(images.length ? [{
      id: `${turnId}:images`,
      turnId,
      type: "imageRead" as const,
      count: images.length,
      status: "completed" as const,
      ...(timestamp === undefined ? {} : { timestamp }),
    }] : [])],
  };
}

function eventTime(event: RuntimeEvent): number | undefined {
  const value = Date.parse(event.timestamp);
  return Number.isFinite(value) ? value : undefined;
}

function upsertTurnItem(pane: ConversationPaneState, conversationId: string, turnId: string, incoming: ThreadItem): ConversationPaneState {
  const existing = pane.turns.find((turn) => turn.id === turnId);
  if (!existing) return { ...pane, turns: [...pane.turns, { id: turnId, conversationId, status: "inProgress", items: [incoming] }] };
  return { ...pane, turns: updateTurn(pane.turns, turnId, (turn) => ({ ...turn, items: upsertItem(turn.items, incoming) })) };
}

function updateTurnItem(pane: ConversationPaneState, id: string, update: (item: ThreadItem) => ThreadItem): ConversationPaneState {
  const turns = pane.turns.map((turn) => turn.items.some((item) => item.id === id)
    ? { ...turn, items: turn.items.map((item) => item.id === id ? update(item) : item) }
    : turn);
  return turns.every((turn, index) => turn === pane.turns[index]) ? pane : { ...pane, turns };
}

function removeTurnItem(pane: ConversationPaneState, id: string): ConversationPaneState {
  const turns = pane.turns.map((turn) => turn.items.some((item) => item.id === id)
    ? { ...turn, items: turn.items.filter((item) => item.id !== id) }
    : turn);
  return turns.every((turn, index) => turn === pane.turns[index]) ? pane : { ...pane, turns };
}

function shouldRemoveCompletedItem(item: ThreadItem): boolean {
  if (item.type === "retry") return item.status === "completed";
  return (item.type === "agentMessage" || item.type === "reasoning") && item.status === "completed" && !item.text;
}

function updateTurn(turns: Turn[], id: string, update: (turn: Turn) => Turn): Turn[] {
  return turns.map((turn) => turn.id === id ? update(turn) : turn);
}

function upsertItem(items: ThreadItem[], incoming: ThreadItem): ThreadItem[] {
  const index = items.findIndex((item) => item.id === incoming.id);
  if (index < 0) return [...items, incoming];
  return items.map((item, itemIndex) => itemIndex === index ? incoming : item);
}
