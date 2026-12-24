import { useEffect, useState } from "react";
import { createProjectPanel, type NewProjectPanelResult } from "./api.js";
import { t } from "./i18n.js";
import { Alert, Button, Dialog, Field, Input, Textarea } from "./ui/index.js";

// A new panel the person makes for one project, from its menu or its Plugins
// sheet: a name and what it should do. The app writes a `project/<name>`
// plugin that already opens in the center, and the project's agent is asked
// to build it out (`POST /projects/:id/plugins/project`).

/** The longest name and description the daemon takes (`project-plugin-scaffold.ts`). */
const TITLE_MAX = 80;
const PURPOSE_MAX = 4000;

export function NewProjectPanelDialog({ projectId, open, busy, onClose, onCreated }: {
  projectId: string;
  open: boolean;
  /** An agent is working in the project; the panel is made once it is done. */
  busy: boolean;
  onClose: () => void;
  /** The panel is in the project: show it, and put its request in the chat. */
  onCreated: (made: NewProjectPanelResult) => void;
}) {
  const [title, setTitle] = useState("");
  const [purpose, setPurpose] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  useEffect(() => {
    if (!open) return;
    setTitle("");
    setPurpose("");
    setError(undefined);
  }, [open, projectId]);

  async function create(): Promise<void> {
    if (!title.trim() || pending || busy) return;
    setPending(true);
    setError(undefined);
    try {
      const made = await createProjectPanel(projectId, { title: title.trim(), ...(purpose.trim() ? { purpose: purpose.trim() } : {}) });
      onClose();
      onCreated(made);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setPending(false);
    }
  }

  return (
    <Dialog open={open} onClose={() => { if (!pending) onClose(); }} title={t("projectPlugins.newPanelTitle")} description={t("projectPlugins.newPanelIntro")}
      footer={<>
        <Button onClick={onClose} disabled={pending}>{t("common.cancel")}</Button>
        <Button variant="primary" type="submit" form="new-project-panel" disabled={pending || busy || !title.trim()}>
          {pending ? t("projectPlugins.newPanelCreating") : t("projectPlugins.newPanelCreate")}
        </Button>
      </>}>
      <form id="new-project-panel" className="new-project-panel" onSubmit={(event) => { event.preventDefault(); void create(); }}>
        {error ? <Alert tone="danger" title={t("projectPlugins.newPanelFailed")}>{error}</Alert> : null}
        {busy ? <Alert title={t("projectPlugins.busy")} /> : null}
        <Field label={t("projectPlugins.newPanelName")}>
          {(props) => <Input {...props} required autoFocus maxLength={TITLE_MAX} placeholder={t("projectPlugins.newPanelNamePlaceholder")}
            value={title} onChange={(event) => setTitle(event.target.value)} />}
        </Field>
        <Field label={t("projectPlugins.newPanelPurpose")} hint={t("projectPlugins.newPanelPurposeHint")}>
          {(props) => <Textarea {...props} rows={5} maxLength={PURPOSE_MAX} placeholder={t("projectPlugins.newPanelPurposePlaceholder")}
            value={purpose} onChange={(event) => setPurpose(event.target.value)} />}
        </Field>
      </form>
    </Dialog>
  );
}
