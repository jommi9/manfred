import { useEffect, useState } from "react";
import type { PlaytestNote } from "../shared/contracts.js";
import { PLAYTEST_NOTES_DIRECTORY } from "../shared/project-layout.js";
import { editedAgo } from "./app-sidebar.js";
import { deletePlaytestNote, fetchPlaytestNoteImage, listPlaytestNotes, updatePlaytestNote } from "./api.js";
import { t } from "./i18n.js";
import { CircleCheck, ClipboardList, MessageSquarePlus, Play, RotateCcw, Trash2, X } from "./icons.js";
import { Alert, Button, Empty, IconButton, SegmentedControl } from "./ui/index.js";

/** Pictures a message carries at most when notes are sent together. */
export const MAX_NOTE_PICTURES = 6;
/** Thumbnails fetched at once; older notes show theirs when they are this recent. */
const MAX_THUMBNAILS = 40;

function message(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

/** What the agent is asked so that notes can put the game back at their moment. */
export const REPLAYABLE_PROMPT = "Make this game replayable from playtest notes. Define window.__OHMYGAME_STATE__ = () => a small plain JSON object (under 32 KB) with everything needed to put the game back at this moment: the level or scene, the player's position, velocity, orientation and mode, the camera, score, timers, and the random seed if there is one. Define window.__OHMYGAME_RESTORE__ = (state) => puts the running game in that state without reloading; it may return a promise and must cope with a state from an older version of the game. Normal gameplay must not depend on either. Then check it with game_use: read the state, play on, restore it, and confirm the game is back where it was.";

/**
 * What the agent reads when notes are sent: each note's words and where its
 * file is, which holds the rest (marks, recent input, errors, the game's
 * state). Written for the agent, so in English like the app's other prompts.
 */
export function playtestNotesPrompt(notes: readonly PlaytestNote[], pictures: number): string {
  const lines = notes.map((note, index) => {
    const text = note.text ? `"${note.text.replace(/\s+/g, " ")}"` : "(a drawing only)";
    const marks = note.shapes.length ? `, ${note.shapes.length} mark${note.shapes.length === 1 ? "" : "s"}` : "";
    const rewound = note.frameTime ? `, rewound to ${Math.abs(note.frameTime).toFixed(1)} s before I paused` : "";
    const errors = note.diagnostics?.length ? `, ${note.diagnostics.length} error${note.diagnostics.length === 1 ? "" : "s"} at the time` : "";
    return `${index + 1}. ${text} on ${note.path}, ${note.pageTime.toFixed(1)} s in${rewound}${marks}${errors}. File: ${PLAYTEST_NOTES_DIRECTORY}/${note.id}/note.json`;
  });
  const attached = pictures === notes.length
    ? `The picture${notes.length === 1 ? " of it is" : "s of them are"} attached, in order.`
    : `The pictures of the first ${pictures} are attached, in order; the others are beside their files.`;
  return [
    `Playtest note${notes.length === 1 ? "" : "s"} I left while playing. ${attached} Each file also has where I drew (in fractions of the page), the keys I pressed in the seconds before, the game's errors then and, if the game defines window.__OHMYGAME_STATE__, its state; leadup.jpg beside it shows the seconds before the moment.`,
    ...lines,
    `When you have dealt with a note, set its "status" to "done" in its file.`,
  ].join("\n");
}

/**
 * Sits beside the game like the Tune panel. Notes are left in the game with F1
 * (or the Sketch button) and wait here until the person sends them to the chat.
 */
export function PlaytestNotesPanel({ projectId, revision, onSend, onPlay, onAskAgent, onClose }: {
  projectId: string;
  /** Changes when a note was left, changed elsewhere, or an agent finished. */
  revision: number;
  onSend: (notes: PlaytestNote[]) => Promise<void>;
  /** Puts the running game back at a note's moment; absent while the game isn't running. */
  onPlay?: (note: PlaytestNote) => Promise<void>;
  onAskAgent?: (text: string) => void;
  onClose: () => void;
}) {
  const [notes, setNotes] = useState<PlaytestNote[]>();
  const [view, setView] = useState<PlaytestNote["status"]>("open");
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [thumbnails, setThumbnails] = useState<Record<string, string>>({});

  useEffect(() => {
    let current = true;
    void listPlaytestNotes(projectId).then((next) => { if (current) { setNotes(next); setError(undefined); } }, (cause) => { if (current) setError(message(cause)); });
    return () => { current = false; };
  }, [projectId, revision]);

  // Pictures come with the person's sign-in, so each is fetched and shown from memory.
  const wanted = (notes ?? []).slice(0, MAX_THUMBNAILS);
  const wantedKey = wanted.map((note) => note.id).join(",");
  useEffect(() => {
    const controller = new AbortController();
    const made: string[] = [];
    void Promise.all(wanted.map(async (note) => {
      try {
        const url = URL.createObjectURL(await fetchPlaytestNoteImage(projectId, note, undefined, controller.signal));
        made.push(url);
        return [note.id, url] as const;
      } catch {
        return undefined;
      }
    })).then((entries) => {
      if (!controller.signal.aborted) setThumbnails(Object.fromEntries(entries.filter((entry) => !!entry)));
    });
    return () => {
      controller.abort();
      for (const url of made) URL.revokeObjectURL(url);
    };
    // The ids say everything the pictures depend on.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, wantedKey]);

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError(undefined);
    try {
      await action();
    } catch (cause) {
      setError(message(cause));
    } finally {
      setBusy(false);
    }
  }
  const replace = (next: PlaytestNote) => setNotes((current) => current?.map((note) => note.id === next.id ? next : note));
  const setStatus = (note: PlaytestNote, status: PlaytestNote["status"]) => run(async () => replace(await updatePlaytestNote(projectId, note.id, { status })));
  const remove = (note: PlaytestNote) => run(async () => {
    await deletePlaytestNote(projectId, note.id);
    setNotes((current) => current?.filter((entry) => entry.id !== note.id));
  });
  // Oldest first, as they happened.
  const send = (chosen: PlaytestNote[]) => run(() => onSend([...chosen].reverse()));

  const replayable = notes?.some((note) => note.state !== undefined) ?? false;
  const open = notes?.filter((note) => note.status === "open") ?? [];
  const done = notes?.filter((note) => note.status === "done") ?? [];
  const shown = view === "open" ? open : done;

  return <aside className="game-tuning-panel playtest-notes-panel" aria-label={t("playtestNotes.title")}>
    <header className="game-tuning-header">
      <strong>{t("playtestNotes.title")}</strong>
      <IconButton size="sm" label={t("playtestNotes.close")} onClick={onClose}><X size="sm" /></IconButton>
    </header>
    {error ? <Alert tone="danger" title={error} /> : null}
    {notes && !notes.length ? <Empty fill icon={<ClipboardList size="md" />} title={t("playtestNotes.emptyTitle")} description={t("playtestNotes.empty")} /> : null}
    {notes?.length ? <>
      <SegmentedControl size="sm" label={t("playtestNotes.title")} value={view} onChange={setView} options={[
        { value: "open", label: t("playtestNotes.open", { count: open.length }) },
        { value: "done", label: t("playtestNotes.done", { count: done.length }) },
      ]} />
      {view === "open" && open.length > 1 ? <Button size="sm" variant="primary" disabled={busy} onClick={() => void send(open)}>{t("playtestNotes.sendAll", { count: open.length })}</Button> : null}
      {!shown.length ? <p className="game-tuning-status">{view === "open" ? t("playtestNotes.noneOpen") : t("playtestNotes.noneDone")}</p> : null}
      <div className="playtest-notes-list">
        {shown.map((note) => <article className="playtest-note" key={note.id}>
          {thumbnails[note.id] ? <img className="playtest-note-picture" src={thumbnails[note.id]} alt="" /> : <div className="playtest-note-picture" />}
          <p className={note.text ? "playtest-note-text" : "playtest-note-text is-empty"}>{note.text || t("playtestNotes.drawingOnly")}</p>
          <small className="playtest-note-meta">
            {[editedAgo(note.createdAt), note.path, ...(note.frameTime ? [t("playtestNotes.rewound", { seconds: Math.abs(note.frameTime).toFixed(1) })] : []), ...(note.diagnostics?.length ? [t("playtestNotes.errors", { count: note.diagnostics.length })] : [])].join(" · ")}
          </small>
          <div className="playtest-note-actions">
            <Button size="sm" disabled={busy} icon={<MessageSquarePlus size="sm" />} onClick={() => void send([note])}>{t("playtestNotes.send")}</Button>
            {note.state !== undefined && onPlay ? <IconButton size="sm" label={t("playtestNotes.playFrom")} disabled={busy} onClick={() => void run(() => onPlay(note))}><Play size="sm" /></IconButton> : null}
            {note.status === "open"
              ? <IconButton size="sm" label={t("playtestNotes.markDone")} disabled={busy} onClick={() => void setStatus(note, "done")}><CircleCheck size="sm" /></IconButton>
              : <IconButton size="sm" label={t("playtestNotes.reopen")} disabled={busy} onClick={() => void setStatus(note, "open")}><RotateCcw size="sm" /></IconButton>}
            <IconButton size="sm" label={t("playtestNotes.delete")} disabled={busy} onClick={() => void remove(note)}><Trash2 size="sm" /></IconButton>
          </div>
        </article>)}
      </div>
      {!replayable && onAskAgent ? <footer className="game-tuning-footer">
        <p className="game-tuning-status">{t("playtestNotes.notReplayable")}</p>
        <div className="game-tuning-actions"><Button size="sm" variant="ghost" onClick={() => onAskAgent(REPLAYABLE_PROMPT)}>{t("playtestNotes.makeReplayable")}</Button></div>
      </footer> : null}
    </> : null}
  </aside>;
}
