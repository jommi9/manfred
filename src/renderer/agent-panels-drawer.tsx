import { useEffect, useRef, useState } from "react";
import type { AgentPanel } from "../shared/contracts.js";
import { deleteAgentPanel, fetchAgentPanelHtml, listAgentPanels, sendAgentPanelMessage } from "./api.js";
import { t } from "./i18n.js";
import { LayoutGrid, RefreshCw, Trash2, X } from "./icons.js";
import { Alert, Button, Empty, IconButton } from "./ui/index.js";

const PANEL_CONTRACT = `Write a folder under .ohmygame/panels/<id>/ (lowercase letters, digits, hyphens) with panel.json ({ "title": "...", "description": "..." }) and index.html. Use window.manfredPanel.sendToGame(payload) to control the running game and window.manfredPanel.onGameMessage((payload) => ...) to display live telemetry. Connect the game via window.__OHMYGAME_PANEL__ = { onMessage(panelId, payload) { ... } } and window.__OHMYGAME_PANEL_EMIT__?.(panelId, payload).`;

export const AGENT_PANEL_STARTERS = [
  {
    id: "config-board",
    labelKey: "agentPanels.starterConfigBoard" as const,
    prompt: `Build a live Config Board panel for this game so I can tweak gameplay feel, physics, camera, and presets while playing. ${PANEL_CONTRACT}`,
  },
  {
    id: "animation-checker",
    labelKey: "agentPanels.starterAnimationChecker" as const,
    prompt: `Build an Animation & Visual Checker panel for this game to scrub poses/states, toggle hitboxes or debug overlays, and test transitions live. ${PANEL_CONTRACT}`,
  },
  {
    id: "state-inspector",
    labelKey: "agentPanels.starterStateInspector" as const,
    prompt: `Build a Live State Inspector panel for this game showing key entities, velocities, timers, and one-click debug actions (reset, jump to state, spawn). ${PANEL_CONTRACT}`,
  },
];

export interface AgentPanelLiveMessage {
  panelId: string;
  payload: unknown;
  seq: number;
}

function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

/**
 * Sits beside the game like the Tune and Notes panels, hosting lightweight
 * HTML/JS tool panels built by the agent under `.ohmygame/panels/<id>/`.
 */
export function AgentPanelsDrawer({
  projectId,
  client,
  previewReady,
  revision,
  liveMessage,
  onAskAgent,
  onCountChange,
  onClose,
}: {
  projectId: string;
  client: string;
  previewReady: boolean;
  revision: number;
  liveMessage?: AgentPanelLiveMessage;
  onAskAgent?: (text: string) => void;
  onCountChange?: (count: number) => void;
  onClose: () => void;
}) {
  const [panels, setPanels] = useState<AgentPanel[]>();
  const [selectedId, setSelectedId] = useState<string>();
  const [html, setHtml] = useState<string>();
  const [reloadCount, setReloadCount] = useState(0);
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);

  useEffect(() => {
    let current = true;
    void listAgentPanels(projectId).then(
      (next) => {
        if (!current) return;
        setPanels(next);
        onCountChange?.(next.length);
        setSelectedId((prev) => (prev && next.some((item) => item.id === prev) ? prev : next[0]?.id));
        setError(undefined);
      },
      (cause) => { if (current) setError(errorMessage(cause)); },
    );
    return () => { current = false; };
  }, [projectId, revision, reloadCount]);

  const active = panels?.find((item) => item.id === selectedId);

  useEffect(() => {
    if (!active) { setHtml(undefined); return; }
    let current = true;
    void fetchAgentPanelHtml(projectId, active.id).then(
      (content) => { if (current) { setHtml(content); setError(undefined); } },
      (cause) => { if (current) setError(errorMessage(cause)); },
    );
    return () => { current = false; };
  }, [projectId, active?.id, active?.updatedAt, revision, reloadCount]);

  // Forward messages from the sandboxed panel iframe to the running game via the daemon.
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (!iframeRef.current || event.source !== iframeRef.current.contentWindow) return;
      const data = event.data as Record<string, unknown> | null;
      if (!data || data.type !== "manfred:panel:to-game" || typeof data.panelId !== "string") return;
      if (!previewReady) return;
      void sendAgentPanelMessage(projectId, client, data.panelId, data.payload).catch((cause) => {
        setError(errorMessage(cause));
      });
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [projectId, client, previewReady]);

  // Forward live telemetry emitted by the running game into the active panel iframe.
  useEffect(() => {
    if (!liveMessage || !active || liveMessage.panelId !== active.id) return;
    iframeRef.current?.contentWindow?.postMessage(
      { type: "manfred:panel:from-game", panelId: liveMessage.panelId, payload: liveMessage.payload },
      "*",
    );
  }, [liveMessage, active?.id]);

  async function removeActive(): Promise<void> {
    if (!active || busy) return;
    setBusy(true);
    try {
      await deleteAgentPanel(projectId, active.id);
      setReloadCount((value) => value + 1);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  }

  return (
    <aside className="game-tuning-panel agent-panels-drawer" aria-label={t("agentPanels.title")}>
      <div className="game-tuning-header">
        <div className="agent-panels-title">
          <LayoutGrid size="sm" />
          <h3>{t("agentPanels.title")}</h3>
        </div>
        <div className="agent-panels-header-actions">
          {active ? (
            <>
              <IconButton size="sm" label={t("agentPanels.reload")} onClick={() => setReloadCount((value) => value + 1)}>
                <RefreshCw size="sm" />
              </IconButton>
              <IconButton size="sm" label={t("agentPanels.delete")} disabled={busy} onClick={() => void removeActive()}>
                <Trash2 size="sm" />
              </IconButton>
            </>
          ) : null}
          <IconButton size="sm" label={t("agentPanels.close")} onClick={onClose}>
            <X size="sm" />
          </IconButton>
        </div>
      </div>

      {error ? <Alert tone="danger" title={error} /> : null}

      {panels && panels.length > 0 ? (
        <>
          <div className="agent-panels-tabs" role="tablist" aria-label={t("agentPanels.title")}>
            {panels.map((panel) => (
              <Button
                key={panel.id}
                size="sm"
                variant={panel.id === active?.id ? "secondary" : "ghost"}
                role="tab"
                aria-selected={panel.id === active?.id}
                onClick={() => setSelectedId(panel.id)}
              >
                {panel.title}
              </Button>
            ))}
          </div>
          {active?.description ? <p className="agent-panels-description">{active.description}</p> : null}
          {active && html !== undefined ? (
            <iframe
              key={`${active.id}:${active.updatedAt}:${reloadCount}`}
              ref={iframeRef}
              className="agent-panels-frame"
              title={active.title}
              sandbox="allow-scripts allow-forms"
              srcDoc={html}
            />
          ) : null}
          {onAskAgent ? (
            <div className="agent-panels-footer">
              <Button size="sm" variant="ghost" onClick={() => onAskAgent(AGENT_PANEL_STARTERS[0]!.prompt)}>
                {t("agentPanels.askAnother")}
              </Button>
            </div>
          ) : null}
        </>
      ) : panels ? (
        <Empty
          title={t("agentPanels.emptyTitle")}
          description={t("agentPanels.emptyBody")}
          action={onAskAgent ? (
            <div className="agent-panels-starters">
              {AGENT_PANEL_STARTERS.map((starter) => (
                <Button key={starter.id} size="sm" variant="secondary" onClick={() => onAskAgent(starter.prompt)}>
                  {t(starter.labelKey)}
                </Button>
              ))}
            </div>
          ) : undefined}
        />
      ) : null}
    </aside>
  );
}
