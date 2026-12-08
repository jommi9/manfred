import { useEffect, useRef, useState, type FormEvent } from "react";
import type { PlaytestLinkState } from "../shared/playtest-link.js";
import { editedAgo } from "./app-sidebar.js";
import { endPlaytestLink, getPlaytestLink, pullPlaytestNotes, setPlaytestHost, sharePlaytestLink } from "./api.js";
import { t } from "./i18n.js";
import { Check, Copy, RefreshCw, Share2 } from "./icons.js";
import { Alert, Button, Field, Input } from "./ui/index.js";

/** How often an open Notes panel looks for friends' notes. */
const CHECK_INTERVAL_MS = 60_000;

function message(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

/**
 * The top of the Notes panel: shares the game with friends by a link and brings back the notes
 * they leave. The link's game and notes sit on a playtest host the person owns, which is set up
 * here once.
 */
export function PlaytestLinkShare({ projectId, onNotes }: {
  projectId: string;
  /** Friends' notes were brought into the project. */
  onNotes: () => void;
}) {
  const [state, setState] = useState<PlaytestLinkState>();
  const [busy, setBusy] = useState<"share" | "check" | "end" | "host">();
  const [error, setError] = useState<string>();
  const [status, setStatus] = useState<string>();
  const [copied, setCopied] = useState(false);
  const [settingUp, setSettingUp] = useState(false);
  const [ending, setEnding] = useState(false);
  const [url, setUrl] = useState("");
  const [key, setKey] = useState("");
  const working = useRef(false);
  const notify = useRef(onNotes);
  notify.current = onNotes;

  /** Looks for friends' notes; a look the panel makes by itself says nothing unless it finds some. */
  async function check(quiet: boolean) {
    if (working.current) return;
    working.current = true;
    if (!quiet) { setBusy("check"); setError(undefined); setStatus(undefined); }
    try {
      const result = await pullPlaytestNotes(projectId);
      setState((current) => current ? { ...current, link: result.link } : current);
      if (result.imported) notify.current();
      if (result.imported || !quiet) setStatus(result.imported ? t("playtestLink.newNotes", { count: result.imported }) : t("playtestLink.noNewNotes"));
      if (result.waiting) setError(t("playtestLink.waiting", { count: result.waiting }));
    } catch (cause) {
      if (!quiet) setError(message(cause));
    } finally {
      working.current = false;
      if (!quiet) setBusy(undefined);
    }
  }

  useEffect(() => {
    let current = true;
    setState(undefined);
    setError(undefined);
    setStatus(undefined);
    setEnding(false);
    void getPlaytestLink(projectId).then((next) => { if (current) setState(next); }, (cause) => { if (current) setError(message(cause)); });
    return () => { current = false; };
  }, [projectId]);

  // While the panel is open, friends' notes arrive by themselves.
  const watching = Boolean(state?.link && state.host.configured);
  useEffect(() => {
    if (!watching) return;
    void check(true);
    const timer = setInterval(() => void check(true), CHECK_INTERVAL_MS);
    return () => clearInterval(timer);
    // `check` reads only the project and refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, watching]);

  async function run(kind: NonNullable<typeof busy>, action: () => Promise<void>) {
    if (working.current) return;
    working.current = true;
    setBusy(kind);
    setError(undefined);
    setStatus(undefined);
    try {
      await action();
    } catch (cause) {
      setError(message(cause));
    } finally {
      working.current = false;
      setBusy(undefined);
    }
  }
  const share = () => run("share", async () => {
    setState(await sharePlaytestLink(projectId));
    setStatus(t("playtestLink.shared"));
  });
  const end = () => run("end", async () => {
    // What friends already wrote comes in before the link goes.
    const last = await pullPlaytestNotes(projectId).catch(() => undefined);
    if (last?.imported) notify.current();
    setState(await endPlaytestLink(projectId));
    setEnding(false);
  });
  const connect = (event: FormEvent) => {
    event.preventDefault();
    void run("host", async () => {
      const host = await setPlaytestHost(url, key);
      setState((current) => ({ ...current, host }));
      setSettingUp(false);
      setKey("");
    });
  };
  async function copy(link: string) {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
      setTimeout(() => setCopied(false), 1_500);
    } catch (cause) {
      setError(message(cause));
    }
  }

  if (!state) return error ? <Alert tone="danger" title={error} /> : null;
  const { link, host } = state;
  return <section className="playtest-link" aria-label={t("playtestLink.title")}>
    {link ? <>
      <div className="playtest-link-row">
        <Input size="sm" readOnly value={link.url} aria-label={t("playtestLink.link")} onFocus={(event) => event.currentTarget.select()} />
        <Button size="sm" variant="primary" icon={copied ? <Check size="sm" /> : <Copy size="sm" />} onClick={() => void copy(link.url)}>{copied ? t("playtestLink.copied") : t("playtestLink.copy")}</Button>
      </div>
      <p className="game-tuning-status">{t("playtestLink.about", { shared: editedAgo(link.sharedAt), count: link.received })}</p>
      {ending ? <div className="game-tuning-actions">
        <span className="game-tuning-status">{t("playtestLink.endConfirm")}</span>
        <Button size="sm" variant="danger" disabled={!!busy} onClick={() => void end()}>{busy === "end" ? t("playtestLink.ending") : t("playtestLink.end")}</Button>
        <Button size="sm" variant="ghost" disabled={!!busy} onClick={() => setEnding(false)}>{t("playtestLink.keep")}</Button>
      </div> : <div className="game-tuning-actions">
        <Button size="sm" disabled={!!busy || !host.configured} icon={<RefreshCw size="sm" />} onClick={() => void check(false)}>{busy === "check" ? t("playtestLink.checking") : t("playtestLink.check")}</Button>
        <Button size="sm" variant="ghost" disabled={!!busy || !host.configured} onClick={() => void share()}>{busy === "share" ? t("playtestLink.sharing") : t("playtestLink.update")}</Button>
        <Button size="sm" variant="ghost" disabled={!!busy} onClick={() => setEnding(true)}>{t("playtestLink.end")}</Button>
      </div>}
    </> : host.configured ? <>
      <Button size="sm" variant="primary" disabled={!!busy} icon={<Share2 size="sm" />} onClick={() => void share()}>{busy === "share" ? t("playtestLink.sharing") : t("playtestLink.share")}</Button>
      <p className="game-tuning-status">{t("playtestLink.intro")}</p>
    </> : settingUp ? <form className="playtest-link-setup" onSubmit={connect}>
      <p className="game-tuning-status">{t("playtestLink.hostIntro")}</p>
      <Field label={t("playtestLink.hostUrl")}>{(field) => <Input {...field} size="sm" type="url" required placeholder="https://" value={url} onChange={(event) => setUrl(event.target.value)} />}</Field>
      <Field label={t("playtestLink.hostKey")}>{(field) => <Input {...field} size="sm" type="password" required autoComplete="off" value={key} onChange={(event) => setKey(event.target.value)} />}</Field>
      <div className="game-tuning-actions">
        <Button size="sm" variant="primary" type="submit" disabled={!!busy}>{busy === "host" ? t("playtestLink.connecting") : t("playtestLink.connect")}</Button>
        <Button size="sm" variant="ghost" type="button" disabled={!!busy} onClick={() => setSettingUp(false)}>{t("playtestLink.cancel")}</Button>
      </div>
    </form> : <>
      <Button size="sm" icon={<Share2 size="sm" />} onClick={() => setSettingUp(true)}>{t("playtestLink.share")}</Button>
      <p className="game-tuning-status">{t("playtestLink.intro")}</p>
    </>}
    {status ? <p className="game-tuning-status is-connected" role="status">{status}</p> : null}
    {error ? <Alert tone="danger" title={error} /> : null}
  </section>;
}
