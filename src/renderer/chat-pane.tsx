import { Activity, useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type {
  AgentContextUsage,
  AgentModel,
  AgentReasoningLevel,
  ConversationCapabilities,
  ConversationSummary,
  LimitResume,
  PendingPrompt,
  PluginMention,
  ProjectState,
  PromptAttachment,
  PromptContext,
  PromptImage,
  PromptMode,
  PromptReference,
  QuestionnaireResponse,
  ThreadItem,
} from "../shared/contracts.js";
import { isWebRuntimeProjectType } from "../shared/project-runtime.js";
import { isAppProjectType } from "./project-types.js";
import { findAgentModel, preferredAgentModel } from "../shared/agent-models.js";
import { isAccountRuntimeId, isAgentRuntimeId, type AgentAccountProfileStatus, type ApprovalDecision } from "../shared/agent-runtimes.js";
import type { ProjectPluginCommand } from "../shared/plugins.js";
import {
  answerApproval,
  answerQuestionnaire,
  ApiError,
  branchConversation,
  cancelPrompt,
  compactConversation,
  deleteArchivedConversation,
  getCheckpointChanges,
  getCheckpointFile,
  getConversation,
  getConversationContextUsage,
  holdQuestionnaire,
  listAccountProfiles,
  listArchivedConversations,
  MODELS_CHANGED_EVENT,
  reapplyCheckpoint,
  removePendingPrompt,
  removeScheduledMessage,
  reviseLastPrompt,
  scheduleMessage,
  sendPrompt,
  setConversationAccountProfile,
  setConversationModel,
  setConversationReasoning,
  skipLimitResume,
  steerPendingPrompt,
  undoCheckpoint,
  updateAgentRuntime,
} from "./api.js";
import { AgentAccountMenu } from "./agent-account-menu.js";
import { AgentTimeline } from "./agent-timeline.js";
import { ApprovalCard } from "./approval-card.js";
import { Composer, type ComposerDraft } from "./composer.js";
import { editedAgo } from "./app-sidebar.js";
import { ConversationMenu, conversationTitle } from "./conversation-menu.js";
import { ConversationInstructionsDialog } from "./conversation-instructions-dialog.js";
import { ErrorBoundary } from "./error-boundary.js";
import { MessageSquarePlus, Spinner, TriangleAlert } from "./icons.js";
import { t } from "./i18n.js";
import { useAgentModels } from "./model-selector.js";
import { notifyPromptSent } from "./agent-notifications.js";
import { place, type PanelNodes } from "./panel-layout.js";
import { useViewedProjectResult } from "./project-attention.js";
import { QuestionnaireCard } from "./questionnaire-card.js";
import type { ConnectionStatus, ConversationPaneState, RendererAction } from "./state.js";
import type { TurnChangesControls } from "./turn-changes.js";
import { Button, Empty, IconButton } from "./ui/index.js";

const MAX_PROMPT_CONTEXTS = 12;

export interface ChatPaneProps {
  projectId: string;
  project?: ProjectState;
  pane?: ConversationPaneState;
  loading?: boolean;
  nodes: PanelNodes;
  visible: boolean;
  /** Whether this pane is the currently focused conversation tab. */
  focused: boolean;
  /**
   * The node the cards that wait on an answer and the composer render into. It
   * moves between this pane and the floating bar, so neither a half-answered
   * question nor a draft is lost on the way.
   */
  inputNode: HTMLDivElement;
  /** When all chat tabs are closed, the focused pane's input node sits in the floating bar. */
  floating?: boolean;
  connection: ConnectionStatus;
  runtimeReady: boolean;
  conversations: ConversationSummary[];
  activeConversationIds: ReadonlySet<string>;
  /** Running conversations that have shown no sign of work for a while, with when they last did. */
  stalledConversations: ReadonlyMap<string, number>;
  /** True when ANY agent in this project is busy (gates project-wide Undo/Publish/Plugins). */
  projectBusy: boolean;
  publishing: boolean;
  restoring: boolean;
  unfinishedRestore: boolean;
  unfinishedRestoreBanner?: React.ReactNode;
  sendingInitialPrompt: boolean;
  initialPromptReturned?: string;
  onClearInitialPromptReturned: () => void;
  workspaceRevision: number;
  capabilities: ConversationCapabilities;
  workspacePlaceholder?: string;
  isPluginWorkspace: boolean;
  initialDraft?: ComposerDraft;
  onInitialDraftHandled?: () => void;
  /** Context chips shown in the composer (design doc, preview picks, plugin panel contexts). */
  chatContexts: Array<{ key: string; kind: PromptContext["kind"]; label: string }>;
  currentDesignContext?: PromptContext;
  previewPicks: Array<{ key: string; context: PromptContext }>;
  shownPanelContexts: Array<{ key: string; context: PromptContext }>;
  onRemoveContext: (key: string) => void;
  onConsumePreviewPicks: (picks: Array<{ key: string; context: PromptContext }>) => void;
  pluginCommands: { slash: ProjectPluginCommand[]; add: ProjectPluginCommand[] };
  onTurnOnPlugin: (plugin: ConversationCapabilities["plugins"][number]) => Promise<boolean>;
  onPluginCommand: (command: ProjectPluginCommand) => Promise<unknown>;
  onSaveDesign: () => Promise<void>;
  onWorkspaceChanged: () => void;
  onSetRestoring: (value: boolean) => void;
  onSetUnfinishedRestore: (value: boolean) => void;
  onRevealSetupPanel: (error: unknown) => boolean;
  onOpenWorkspaceFile?: (path: string) => void;
  onOpenInBrowser?: (url: string) => void;
  onAddToChat: (text: string, conversationId: string) => void;
  onSelectConversation: (conversationId: string) => void;
  onNewConversation: () => void;
  creatingConversation: boolean;
  onBranchCreated: (conversationId: string) => void;
  onRenameConversation: (conversationId: string, title: string) => Promise<void>;
  onArchiveConversation: (conversationId: string) => Promise<void>;
  onUnarchiveConversation: (conversationId: string) => Promise<void>;
  onOpenPublish?: () => void;
  projectNotice?: string;
  dispatch: React.Dispatch<RendererAction>;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function leftUnfinished(error: unknown): boolean {
  return error instanceof ApiError && (error.code === "CHECKPOINT_INCOMPLETE" || error.code === "workspace_recovery");
}

function TimelineSkeleton() {
  return (
    <div className="timeline-skeleton" aria-label={t("projectShell.loading")}>
      <span />
      <span />
      <span />
    </div>
  );
}

/** Says that this conversation's agent has gone quiet, and for how long, with a way to stop it. */
function StalledNotice({ since, onStop }: { since: number; onStop: () => void }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  return (
    <div className="composer-notice is-card" role="status">
      <TriangleAlert size="sm" aria-hidden="true" />
      <span>{t("projectShell.stalled", { ago: editedAgo(new Date(since).toISOString(), now) })}</span>
      <Button size="sm" variant="ghost" onClick={onStop}>{t("projectShell.stopStalled")}</Button>
    </div>
  );
}

function ChatStart({ type }: { type: string }) {
  const key = isAppProjectType(type) ? type : "other";
  return <div className="chat-start"><Empty fill title={t("projectShell.start.title")} description={t(`projectShell.start.${key}`)} /></div>;
}

export function ChatPane({
  projectId,
  project,
  pane,
  loading = false,
  nodes,
  visible,
  focused,
  inputNode,
  floating = false,
  connection,
  runtimeReady,
  conversations,
  activeConversationIds,
  stalledConversations,
  projectBusy,
  publishing,
  restoring,
  unfinishedRestore,
  unfinishedRestoreBanner,
  sendingInitialPrompt,
  initialPromptReturned,
  onClearInitialPromptReturned,
  workspaceRevision,
  capabilities,
  workspacePlaceholder,
  isPluginWorkspace,
  initialDraft,
  onInitialDraftHandled,
  chatContexts,
  currentDesignContext,
  previewPicks,
  shownPanelContexts,
  onRemoveContext,
  onConsumePreviewPicks,
  pluginCommands,
  onTurnOnPlugin,
  onPluginCommand,
  onSaveDesign,
  onWorkspaceChanged,
  onSetRestoring,
  onSetUnfinishedRestore,
  onRevealSetupPanel,
  onOpenWorkspaceFile,
  onOpenInBrowser,
  onAddToChat,
  onSelectConversation,
  onNewConversation,
  creatingConversation,
  onBranchCreated,
  onRenameConversation,
  onArchiveConversation,
  onUnarchiveConversation,
  onOpenPublish,
  projectNotice,
  dispatch,
}: ChatPaneProps) {
  const conversation = pane?.conversation;
  const settings = pane?.settings ?? {};
  const turns = pane?.turns ?? [];
  const pendingPrompts = pane?.pendingPrompts ?? [];
  const scheduledMessages = pane?.scheduledMessages ?? [];
  const agent = pane?.agent ?? { status: "idle" as const };

  const [paneNotice, setPaneNotice] = useState<string>();
  const [modelChanging, setModelChanging] = useState(false);
  const [branching, setBranching] = useState(false);
  const [instructionsOpen, setInstructionsOpen] = useState(false);
  const [accountProfiles, setAccountProfiles] = useState<AgentAccountProfileStatus[]>([]);

  const timeline = useRef<HTMLDivElement>(null);
  const followTimeline = useRef(true);
  // The floating bar places the node while floating and parks it as it closes.
  useLayoutEffect(() => {
    if (!floating && visible && timeline.current) place(timeline.current, inputNode);
  }, [floating, visible, inputNode, conversation?.id]);

  useEffect(() => {
    const element = timeline.current;
    if (element && followTimeline.current && visible) {
      const frame = requestAnimationFrame(() => { element.scrollTop = element.scrollHeight; });
      return () => cancelAnimationFrame(frame);
    }
  }, [turns, visible]);

  useEffect(() => {
    const element = timeline.current;
    if (!element) return;
    const observer = new ResizeObserver(() => {
      if (followTimeline.current) element.scrollTop = element.scrollHeight;
    });
    for (const child of element.children) {
      for (const box of child === inputNode ? child.children : [child]) observer.observe(box);
    }
    observer.observe(element);
    return () => observer.disconnect();
  }, [conversation?.id, agent.status, visible, inputNode]);

  const viewResult = useViewedProjectResult(
    projectId,
    conversation?.id,
    pane?.eventEpoch,
    pane?.lastEventId ?? 0,
    Boolean(pane) && connection === "open" && runtimeReady && visible,
    followTimeline,
  );

  const accountRuntime = isAccountRuntimeId(settings.model?.provider) ? settings.model.provider : undefined;
  const storedProfileId = accountRuntime ? settings.accountProfiles?.[accountRuntime] ?? "system" : "system";
  const selectedProfileId = accountProfiles.length && !accountProfiles.some((profile) => profile.id === storedProfileId) ? "system" : storedProfileId;
  const activeAgentAuth = useMemo(() => (
    isAgentRuntimeId(settings.model?.provider)
      ? { runtime: settings.model.provider, ...(accountRuntime ? { profileId: selectedProfileId } : {}) }
      : undefined
  ), [settings.model?.provider, accountRuntime, selectedProfileId]);

  const modelCatalog = useAgentModels({
    enabled: Boolean(conversation),
    agentRuntimes: true,
    accountProfiles: {
      "claude-code-cli": settings.accountProfiles?.["claude-code-cli"] ?? "system",
      "codex-cli": settings.accountProfiles?.["codex-cli"] ?? "system",
    },
  });

  useEffect(() => {
    setAccountProfiles([]);
    if (!accountRuntime) return;
    let disposed = false;
    const load = () => void listAccountProfiles(accountRuntime).then((profiles) => { if (!disposed) setAccountProfiles(profiles); }).catch(() => {});
    load();
    window.addEventListener("focus", load);
    window.addEventListener(MODELS_CHANGED_EVENT, load);
    return () => { disposed = true; window.removeEventListener("focus", load); window.removeEventListener(MODELS_CHANGED_EVENT, load); };
  }, [accountRuntime]);

  const selectedModel = settings.model;
  const effectiveModel = selectedModel
    ? findAgentModel(modelCatalog.models, selectedModel) ?? findAgentModel(modelCatalog.hiddenModels ?? [], selectedModel) ?? selectedModel
    : preferredAgentModel(modelCatalog.models, undefined, modelCatalog.defaultModel);
  const displayedModel = settings.model ?? modelCatalog.defaultModel ?? modelCatalog.models[0];

  const activeTurn = turns.findLast((turn) => turn.status === "inProgress");
  const items = turns.flatMap((turn) => turn.items);
  const questionnaire = activeTurn?.items.find((item): item is Extract<ThreadItem, { type: "userInputRequest" }> => (
    item.type === "userInputRequest" && item.status === "inProgress"
  ));
  const approvals = (activeTurn?.items ?? []).filter((item): item is Extract<ThreadItem, { type: "approvalRequest" }> => (
    item.type === "approvalRequest" && item.status === "inProgress"
  ));
  const approval = approvals[0];
  const approvalAgent = approval ? modelCatalog.models.find((model) => model.provider === settings.model?.provider)?.providerName : undefined;
  const currentConversationBusy = Boolean(activeTurn);
  const paneBusy = (focused && sendingInitialPrompt) || currentConversationBusy || agent.status === "running" || agent.status === "cancelling";
  const activePlanItem = activeTurn
    ? activeTurn.items.findLast((item) => item.type === "plan")
    : undefined;
  const activePlan = activePlanItem?.type === "plan" ? activePlanItem.plan : undefined;

  const readStartingSettings = useCallback((targetProjectId: string, targetConversationId: string) => {
    if (settings.model) return;
    void getConversation(targetProjectId, targetConversationId)
      .then((detail) => dispatch({ type: "conversation-settings", conversationId: targetConversationId, settings: detail.settings }))
      .catch(() => undefined);
  }, [settings.model, dispatch]);

  const submitPrompt = async (
    nextPrompt: string,
    mentions: PluginMention[],
    images: PromptImage[],
    mode: PromptMode,
    attachments: PromptAttachment[] = [],
    references: PromptReference[] = [],
    designContexts: PromptContext[] = [],
  ): Promise<boolean> => {
    if (!project || !conversation) return false;
    followTimeline.current = true;
    setPaneNotice(undefined);
    dispatch({ type: "notice", message: undefined });
    try {
      await onSaveDesign();
      notifyPromptSent();
      const picks = focused ? previewPicks : [];
      const sent = [
        ...designContexts,
        ...(focused && currentDesignContext ? [currentDesignContext] : []),
        ...picks.map((item) => item.context),
      ];
      const extraPanelContexts = focused
        ? shownPanelContexts.slice(0, Math.max(0, MAX_PROMPT_CONTEXTS - sent.length)).map((item) => item.context)
        : [];
      await sendPrompt(
        project.id,
        conversation.id,
        nextPrompt,
        references,
        images,
        mode,
        mentions,
        attachments,
        [...sent, ...extraPanelContexts],
      );
      readStartingSettings(project.id, conversation.id);
      if (picks.length) onConsumePreviewPicks(picks);
      if (images.length || attachments.length) onWorkspaceChanged();
      if (focused) onClearInitialPromptReturned();
      return true;
    } catch (error) {
      onRevealSetupPanel(error);
      setPaneNotice(errorMessage(error));
      return false;
    }
  };

  const compactCurrentConversation = async (instructions?: string): Promise<void> => {
    if (!project || !conversation || paneBusy || connection !== "open") return;
    setPaneNotice(undefined);
    try {
      await compactConversation(project.id, conversation.id, instructions);
    } catch (error) {
      setPaneNotice(errorMessage(error));
    }
  };

  const currentContextUsage = useCallback(async (passive = false): Promise<AgentContextUsage | undefined> => {
    if (!projectId || !conversation?.id) return undefined;
    return getConversationContextUsage(projectId, conversation.id, passive);
  }, [projectId, conversation?.id]);

  const limitProvider = settings.model?.provider;
  const [limitResume, setLimitResume] = useState<LimitResume>();
  const [limitResumeRevision, reviseLimitResume] = useReducer((revision: number) => revision + 1, 0);
  const limitResumeKey = JSON.stringify([
    conversation?.id,
    turns.findLast((turn) => turn.status === "failed")?.id,
    currentConversationBusy,
    restoring,
    limitProvider,
    selectedProfileId,
    visible,
  ]);
  useEffect(() => setLimitResume(undefined), [limitResumeKey]);
  useEffect(() => {
    if (!visible || !conversation?.id) return;
    let disposed = false;
    void currentContextUsage(true).then((usage) => { if (!disposed) setLimitResume(usage?.limitResume); }).catch(() => {});
    return () => { disposed = true; };
  }, [limitResumeKey, limitResumeRevision, currentContextUsage, visible, conversation?.id]);

  const changeLimitResume = useCallback((change: Promise<unknown>): void => {
    void change.then(reviseLimitResume).catch((error) => setPaneNotice(errorMessage(error)));
  }, []);
  const onLimitResumeChange = useCallback((on: boolean): void => {
    if (isAgentRuntimeId(limitProvider)) changeLimitResume(updateAgentRuntime(limitProvider, { autoContinue: on }));
  }, [limitProvider, changeLimitResume]);

  const respondToApproval = async (decision: ApprovalDecision): Promise<boolean> => {
    if (!project || !conversation || !approval) return false;
    try {
      await answerApproval(project.id, conversation.id, approval.requestId, decision);
      return true;
    } catch (error) {
      setPaneNotice(errorMessage(error));
      return false;
    }
  };

  const respondToQuestionnaire = async (answers: QuestionnaireResponse[], cancelled = false): Promise<boolean> => {
    if (!project || !conversation || !questionnaire) return false;
    try {
      await answerQuestionnaire(project.id, conversation.id, {
        requestId: questionnaire.requestId,
        ...(cancelled ? { cancelled: true } : { answers }),
      });
      return true;
    } catch (error) {
      setPaneNotice(errorMessage(error));
      return false;
    }
  };

  const onSaveDesignRef = useRef(onSaveDesign);
  onSaveDesignRef.current = onSaveDesign;
  const onBranchCreatedRef = useRef(onBranchCreated);
  onBranchCreatedRef.current = onBranchCreated;
  const onAddToChatRef = useRef(onAddToChat);
  onAddToChatRef.current = onAddToChat;
  const onSelectConversationRef = useRef(onSelectConversation);
  onSelectConversationRef.current = onSelectConversation;

  const revisePrompt = useCallback(async (nextPrompt: string): Promise<boolean> => {
    if (!projectId || !conversation?.id || paneBusy || pendingPrompts.length > 0 || connection !== "open") return false;
    followTimeline.current = true;
    setPaneNotice(undefined);
    try {
      await reviseLastPrompt(projectId, conversation.id, nextPrompt);
      return true;
    } catch (error) {
      setPaneNotice(errorMessage(error));
      return false;
    }
  }, [projectId, conversation?.id, paneBusy, pendingPrompts.length, connection]);

  const loadedConversationId = conversation?.id;
  // Whole-folder Undo/Reapply waits until EVERY agent in the project is idle.
  const turnChangesDisabled = projectBusy || restoring || unfinishedRestore || publishing || connection !== "open";
  const fileControls = useMemo((): TurnChangesControls | undefined => {
    if (loadedConversationId === undefined) return undefined;
    const change = (operation: typeof undoCheckpoint): TurnChangesControls["undo"] => async (checkpointId, conflicts, expected) => {
      onSetRestoring(true);
      try {
        await onSaveDesignRef.current();
        return { status: "done", ...await operation(projectId, loadedConversationId, checkpointId, conflicts, expected) };
      } catch (error) {
        if (error instanceof ApiError && error.status === 409 && error.conflicts) {
          return { status: "conflicts", conflicts: error.conflicts, blocked: Boolean(error.blocked) };
        }
        if (leftUnfinished(error)) onSetUnfinishedRestore(true);
        return { status: "failed", message: errorMessage(error) };
      } finally { onSetRestoring(false); }
    };
    return {
      disabled: turnChangesDisabled,
      load: (checkpointId) => getCheckpointChanges(projectId, loadedConversationId, checkpointId),
      file: (checkpointId, path) => getCheckpointFile(projectId, loadedConversationId, checkpointId, path),
      undo: change(undoCheckpoint),
      reapply: change(reapplyCheckpoint),
    };
  }, [projectId, loadedConversationId, turnChangesDisabled, onSetRestoring, onSetUnfinishedRestore]);
  // Apart from the above, so a renamed conversation doesn't make every turn load its files again.
  const turnChanges = useMemo(() => fileControls && {
    ...fileControls,
    conversationTitle: (id: string) => conversationTitle(conversations, id),
    openConversation: (id: string) => onSelectConversationRef.current(id),
  }, [fileControls, conversations]);

  const stalledSince = conversation ? stalledConversations.get(conversation.id) : undefined;
  const stopAgent = async () => {
    const turnId = activeTurn?.id;
    if (!project || !conversation || !turnId || !currentConversationBusy) return;
    try {
      await cancelPrompt(project.id, conversation.id, turnId);
    } catch (error) {
      setPaneNotice(errorMessage(error));
    }
  };

  const conversationAction = async (action: (targetProjectId: string, targetConversationId: string) => Promise<void>): Promise<boolean> => {
    if (!project || !conversation) return false;
    try {
      await action(project.id, conversation.id);
      return true;
    } catch (error) {
      setPaneNotice(errorMessage(error));
      return false;
    }
  };

  const changeAccountProfile = async (profileId: string) => {
    if (!project || !conversation || !accountRuntime || paneBusy || modelChanging) return;
    setModelChanging(true);
    try {
      const changed = await setConversationAccountProfile(project.id, conversation.id, accountRuntime, profileId);
      dispatch({
        type: "conversation-settings",
        conversationId: conversation.id,
        settings: {
          ...settings,
          accountProfiles: { ...settings.accountProfiles, [accountRuntime]: profileId },
          ...(changed.model ? { model: changed.model, nativeReasoningLevel: changed.nativeReasoningLevel } : {}),
        },
      });
    } catch (error) { setPaneNotice(errorMessage(error)); }
    finally { setModelChanging(false); }
  };

  const changeModel = async (model: AgentModel) => {
    if (!project || !conversation || paneBusy || modelChanging) return;
    setModelChanging(true);
    setPaneNotice(undefined);
    try {
      const nextSettings = await setConversationModel(project.id, conversation.id, model);
      dispatch({ type: "conversation-settings", conversationId: conversation.id, settings: nextSettings });
    } catch (error) {
      setPaneNotice(errorMessage(error));
    } finally {
      setModelChanging(false);
    }
  };

  const changeReasoning = async (level: AgentReasoningLevel) => {
    if (!project || !conversation || paneBusy || modelChanging) return;
    setModelChanging(true);
    setPaneNotice(undefined);
    try {
      const reasoningLevel = await setConversationReasoning(project.id, conversation.id, level);
      if (!displayedModel) return;
      dispatch({ type: "conversation-settings", conversationId: conversation.id, settings: { ...settings, model: displayedModel, reasoningLevel } });
    } catch (error) {
      setPaneNotice(errorMessage(error));
    } finally {
      setModelChanging(false);
    }
  };

  const changeNativeReasoning = async (level: string) => {
    if (!project || !conversation || !displayedModel || paneBusy || modelChanging) return;
    setModelChanging(true);
    try {
      const nativeReasoningLevel = await setConversationReasoning(project.id, conversation.id, level);
      dispatch({ type: "conversation-settings", conversationId: conversation.id, settings: { ...settings, model: displayedModel, nativeReasoningLevel } });
    } catch (error) { setPaneNotice(errorMessage(error)); }
    finally { setModelChanging(false); }
  };

  const branchChat = useCallback(async (entryId: string) => {
    if (!projectId || !conversation?.id || creatingConversation || branching || !window.confirm(t("timeline.branchConfirm"))) return;
    setBranching(true);
    setPaneNotice(undefined);
    try {
      const created = await branchConversation(projectId, conversation.id, entryId);
      onBranchCreatedRef.current(created.id);
    } catch (error) {
      setPaneNotice(errorMessage(error));
    } finally { setBranching(false); }
  }, [projectId, conversation?.id, creatingConversation, branching]);

  const handleAddToChat = useCallback((text: string) => {
    if (conversation?.id) onAddToChatRef.current(text, conversation.id);
  }, [conversation?.id]);

  const shownNotice = connection === "reconnecting"
    ? t("projectShell.reconnecting")
    : paneNotice ?? (focused ? projectNotice : undefined);

  const composerPortal = createPortal(<>
    {approval ? (
      <ApprovalCard
        request={approval}
        agentName={approvalAgent}
        waiting={approvals.length - 1}
        onDecide={respondToApproval}
      />
    ) : null}

    {questionnaire ? (
      <QuestionnaireCard
        request={questionnaire}
        onInteract={async () => {
          if (!project || !conversation) return false;
          try { await holdQuestionnaire(project.id, conversation.id, questionnaire.requestId); return true; }
          catch (error) { setPaneNotice(errorMessage(error)); return false; }
        }}
        onSubmit={(answers) => respondToQuestionnaire(answers)}
        onSkip={() => respondToQuestionnaire([], true)}
      />
    ) : null}

    {focused ? unfinishedRestoreBanner : null}

    {stalledSince !== undefined && currentConversationBusy && agent.status !== "cancelling" ? (
      <StalledNotice since={stalledSince} onStop={() => void stopAgent()} />
    ) : null}

    {!questionnaire || questionnaire.blocking === false ? <Composer
      key={conversation?.id}
      projectId={project?.id}
      conversationId={conversation?.id}
      supportsDesign={project?.type !== "asset-canvas" && !isPluginWorkspace}
      placeholder={workspacePlaceholder}
      conversationReady={Boolean(conversation) && connection === "open"}
      running={currentConversationBusy}
      stopping={agent.status === "cancelling" || (focused && sendingInitialPrompt)}
      pendingPrompts={pendingPrompts}
      scheduledMessages={scheduledMessages}
      plan={activePlan}
      notice={shownNotice}
      status={focused ? initialPromptReturned : undefined}
      limitResumeArmed={limitResume?.state === "armed"}
      onSkipLimitResume={() => { if (project && conversation) changeLimitResume(skipLimitResume(project.id, conversation.id)); }}
      models={modelCatalog.models}
      modelStatus={modelCatalog.status}
      model={effectiveModel}
      reasoningLevel={settings.reasoningLevel}
      nativeReasoningLevel={settings.nativeReasoningLevel}
      accountProfileId={accountRuntime ? selectedProfileId : undefined}
      modelChanging={modelChanging}
      promptHistory={[
        ...items.flatMap((item) => item.type === "userMessage" && item.text.trim()
          ? [{ prompt: item.text, mentions: item.mentions ?? [] }]
          : []),
        ...pendingPrompts.flatMap((item) => item.prompt.trim()
          ? [{ prompt: item.prompt, mentions: item.mentions }]
          : []),
      ]}
      capabilities={capabilities}
      initialDraft={focused ? initialDraft : undefined}
      onInitialDraftHandled={focused ? onInitialDraftHandled : undefined}
      onSubmit={submitPrompt}
      contexts={focused ? chatContexts : []}
      onRemoveContext={onRemoveContext}
      onCompact={compactCurrentConversation}
      onContextUsage={currentContextUsage}
      onModelChange={(model) => void changeModel(model)}
      onReasoningChange={(level) => void changeReasoning(level)}
      onNativeReasoningChange={(level) => void changeNativeReasoning(level)}
      onStop={() => void stopAgent()}
      onRemovePending={(turnId) => conversationAction((pid, cid) => removePendingPrompt(pid, cid, turnId))}
      onSteerPending={(turnId) => conversationAction((pid, cid) => steerPendingPrompt(pid, cid, turnId))}
      onEditPending={(item: PendingPrompt) => conversationAction((pid, cid) => removePendingPrompt(pid, cid, item.turnId))}
      onScheduleMessage={(prompt, at) => conversationAction((pid, cid) => scheduleMessage(pid, cid, { prompt, at }))}
      onRemoveScheduled={(id) => conversationAction((pid, cid) => removeScheduledMessage(pid, cid, id))}
      canPublish={Boolean(project && isWebRuntimeProjectType(project.type) && !publishing && !projectBusy)}
      onPublish={onOpenPublish}
      pluginCommands={pluginCommands}
      onTurnOnPlugin={onTurnOnPlugin}
      onPluginCommand={(command) => void onPluginCommand(command)}
    /> : null}
  </>, inputNode);

  return (
    <>
      {composerPortal}
      {createPortal(<div className="chat-header-actions">
        {accountRuntime && accountProfiles.length > 1 ? <AgentAccountMenu
          runtime={accountRuntime}
          profiles={accountProfiles}
          value={selectedProfileId}
          disabled={paneBusy || modelChanging || connection !== "open"}
          onChange={(profileId) => void changeAccountProfile(profileId)}
          onRefresh={async () => { await listAccountProfiles(accountRuntime, true); window.dispatchEvent(new Event(MODELS_CHANGED_EVENT)); }}
        /> : null}
        <ConversationMenu
          conversations={conversations}
          currentConversationId={conversation?.id}
          activeConversationId={activeTurn?.conversationId}
          activeConversationIds={activeConversationIds}
          stalledConversations={stalledConversations}
          disabled={!conversation}
          onRename={onRenameConversation}
          onSelect={onSelectConversation}
          onArchive={onArchiveConversation}
          archive={project ? {
            list: () => listArchivedConversations(project.id),
            restore: onUnarchiveConversation,
            remove: (id) => deleteArchivedConversation(project.id, id),
          } : undefined}
          onShowInstructions={() => setInstructionsOpen(true)}
        />
        <IconButton
          size="sm"
          disabled={!project || creatingConversation}
          onClick={onNewConversation}
          label={t("projectShell.newConversation")}
        >
          {creatingConversation ? <Spinner size="sm" /> : <MessageSquarePlus size="sm" />}
        </IconButton>
      </div>, nodes.toolbar)}
      {instructionsOpen && projectId && conversation ? (
        <ConversationInstructionsDialog projectId={projectId} conversationId={conversation.id} onClose={() => setInstructionsOpen(false)} />
      ) : null}
      {createPortal(<section className="agent-pane" aria-label={t("workspace.agent")}>
        <div
          className="agent-body"
          ref={timeline}
          onScroll={(event) => {
            const element = event.currentTarget;
            followTimeline.current = element.scrollHeight - element.scrollTop - element.clientHeight < 80;
            viewResult();
          }}
        >
          <div className="timeline" aria-live="polite">
            {loading || !pane ? <TimelineSkeleton /> : null}
            {project && pane && turns.length === 0 && pendingPrompts.length === 0 ? <ChatStart type={project.type} /> : null}
            <Activity mode={visible ? "visible" : "hidden"}>
              <ErrorBoundary label={t("errorBoundary.label.conversation")} resetKey={conversation?.id}>
                <AgentTimeline
                  turns={turns}
                  projectId={projectId}
                  workspacePath={project?.workspacePath}
                  onOpenWorkspaceFile={project ? onOpenWorkspaceFile : undefined}
                  onOpenInBrowser={onOpenInBrowser}
                  revisionDisabled={paneBusy || restoring || unfinishedRestore || pendingPrompts.length > 0 || connection !== "open"}
                  waitingForInput={Boolean((questionnaire && questionnaire.blocking !== false) || approval)}
                  onRevise={revisePrompt}
                  changeControls={turnChanges}
                  workspaceRevision={workspaceRevision}
                  onAddToChat={handleAddToChat}
                  onBranch={branchChat}
                  branchDisabled={creatingConversation || branching || connection !== "open"}
                  plugins={capabilities.plugins}
                  limitResume={visible ? limitResume : undefined}
                  onLimitResumeChange={onLimitResumeChange}
                  activeAgentAuth={activeAgentAuth}
                />
              </ErrorBoundary>
            </Activity>
          </div>
        </div>
      </section>, nodes.body)}
    </>
  );
}
