import { randomBytes } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type { PlaytestNote, PlaytestNoteInput, PlaytestNoteShape, ProjectState } from "../shared/contracts.js";
import type { GameTuningScalar } from "../shared/game-tuning.js";
import type { PreviewDiagnostic } from "../shared/preview-diagnostics.js";
import { PLAYTEST_NOTES_DIRECTORY } from "../shared/project-layout.js";
import { previewPagePath } from "../shared/preview-page.js";
import { realFolders } from "./project-layout.js";

// A note is written by the person, in the game, while it is frozen: a few
// words, marks on the frame, and what was going on. The page sends it, so
// everything in it is bounded here, and it reaches a message only when the
// person sends it from the Notes panel or the editor asked for it.

export const MAX_PLAYTEST_NOTE_IMAGE_BYTES = 4 * 1024 * 1024;
export const MAX_PLAYTEST_NOTE_SIDE = 4096;
/** The largest report a page may send: three pictures and the note. */
export const MAX_PLAYTEST_NOTE_REPORT_BYTES = 16 * 1024 * 1024;
const MAX_TEXT = 4_000;
const MAX_SHAPES = 50;
const MAX_POINTS = 256;
const MAX_INPUTS = 400;
const MAX_STATE_BYTES = 32 * 1024;
/** Notes a project keeps; past this a new one is refused until some are deleted. */
export const MAX_PLAYTEST_NOTES = 300;
/** A page can't write notes faster than a person can. */
const MIN_PAGE_INTERVAL_MS = 750;
const ID = /^\d{8}-\d{6}-[a-z0-9]{4}$/;
const IMAGE_NAME = /^(frame|sketch|leadup)\.(jpg|png)$/;
/** How far back a note can be rewound, in seconds. */
const MAX_REWIND_SECONDS = 30;

type Project = Pick<ProjectState, "id" | "workspacePath">;

export interface PlaytestNoteImage {
  mediaType: "image/jpeg" | "image/png";
  data: Buffer;
  width: number;
  height: number;
}

/** A note as a page sent it, checked and bounded, before it is stored. */
export interface PlaytestNoteReport {
  text: string;
  path: string;
  viewport: { width: number; height: number };
  pageTime: number;
  frameTime?: number;
  shapes: PlaytestNoteShape[];
  inputs: PlaytestNoteInput[];
  state?: unknown;
  frame: PlaytestNoteImage;
  sketch?: PlaytestNoteImage;
  leadup?: PlaytestNoteImage;
}

export class PlaytestNoteError extends Error {}

const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const fraction = (value: unknown) => finite(value) ? Math.round(Math.min(1, Math.max(0, value)) * 10_000) / 10_000 : undefined;

/** A picture from a page: a JPEG or PNG data URL whose bytes are what it says. */
export function playtestNoteImage(value: unknown): PlaytestNoteImage | undefined {
  if (!value || typeof value !== "object") return undefined;
  const item = value as Record<string, unknown>;
  const match = typeof item.image === "string" ? /^data:(image\/(?:jpeg|png));base64,([A-Za-z0-9+/]+={0,2})$/.exec(item.image) : null;
  const side = (field: unknown) => typeof field === "number" && Number.isInteger(field) && field > 0 && field <= MAX_PLAYTEST_NOTE_SIDE ? field : undefined;
  const width = side(item.width), height = side(item.height);
  if (!match || width === undefined || height === undefined) return undefined;
  const data = Buffer.from(match[2], "base64");
  const jpeg = data[0] === 0xff && data[1] === 0xd8;
  const png = data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  if (!data.length || data.length > MAX_PLAYTEST_NOTE_IMAGE_BYTES || (match[1] === "image/jpeg" ? !jpeg : !png)) return undefined;
  return { mediaType: match[1] as PlaytestNoteImage["mediaType"], data, width, height };
}

function shapeTarget(value: unknown): PlaytestNoteShape["target"] | undefined {
  if (!value || typeof value !== "object") return undefined;
  const item = value as Record<string, unknown>;
  const box = item.box as Record<string, unknown> | undefined;
  if (typeof item.tag !== "string" || !/^[a-z][a-z0-9-]{0,40}$/.test(item.tag) || typeof item.selector !== "string" || !item.selector
    || !finite(box?.x) || !finite(box?.y) || !finite(box?.width) || !finite(box?.height)) return undefined;
  const text = typeof item.text === "string" ? item.text.replace(/\s+/g, " ").trim().slice(0, 120) : "";
  return {
    tag: item.tag,
    ...(text ? { text } : {}),
    selector: item.selector.slice(0, 500),
    box: { x: Math.round(box.x as number), y: Math.round(box.y as number), width: Math.round(box.width as number), height: Math.round(box.height as number) },
  };
}

function shape(value: unknown): PlaytestNoteShape | undefined {
  if (!value || typeof value !== "object") return undefined;
  const item = value as Record<string, unknown>;
  if (item.kind !== "pen" && item.kind !== "arrow" && item.kind !== "box") return undefined;
  if (!Array.isArray(item.points) || !item.points.length || item.points.length > MAX_POINTS) return undefined;
  const points: [number, number][] = [];
  for (const point of item.points) {
    const x = Array.isArray(point) ? fraction(point[0]) : undefined, y = Array.isArray(point) ? fraction(point[1]) : undefined;
    if (x === undefined || y === undefined) return undefined;
    points.push([x, y]);
  }
  const target = shapeTarget(item.target);
  return {
    kind: item.kind,
    points: item.kind === "pen" ? points : [points[0], points[points.length - 1]],
    ...(target ? { target } : {}),
  };
}

function input(value: unknown): PlaytestNoteInput | undefined {
  if (!value || typeof value !== "object") return undefined;
  const item = value as Record<string, unknown>;
  if (!["keydown", "keyup", "pointerdown", "pointerup"].includes(item.type as string) || !finite(item.t) || item.t > 0 || item.t < -60) return undefined;
  const entry: PlaytestNoteInput = { t: Math.round(item.t * 1000) / 1000, type: item.type as PlaytestNoteInput["type"] };
  if (entry.type.startsWith("key")) {
    if (typeof item.code !== "string" || !/^[A-Za-z0-9]{1,32}$/.test(item.code)) return undefined;
    entry.code = item.code;
  } else {
    if (typeof item.button === "number" && Number.isInteger(item.button) && item.button >= 0 && item.button <= 10) entry.button = item.button;
    const x = fraction(item.x), y = fraction(item.y);
    if (x !== undefined && y !== undefined) Object.assign(entry, { x, y });
  }
  return entry;
}

/**
 * A note as the bridge sent it, decoded and bounded; null when the person put
 * the note away without writing or drawing anything.
 */
export function playtestNoteReport(value: unknown, pagePath: unknown): PlaytestNoteReport | null | undefined {
  if (value === null) return null;
  if (!value || typeof value !== "object") return undefined;
  const item = value as Record<string, unknown>;
  const note = item.note as Record<string, unknown> | undefined;
  const frame = playtestNoteImage(item.frame);
  const sketch = item.sketch === undefined ? undefined : playtestNoteImage(item.sketch);
  const leadup = item.leadup === undefined ? undefined : playtestNoteImage(item.leadup);
  if (!note || typeof note !== "object" || !frame || (item.sketch !== undefined && !sketch) || (item.leadup !== undefined && !leadup)) return undefined;
  if (note.frameTime !== undefined && (!finite(note.frameTime) || note.frameTime > 0 || note.frameTime < -MAX_REWIND_SECONDS)) return undefined;
  if (typeof note.text !== "string" || note.text.length > MAX_TEXT) return undefined;
  const viewport = note.viewport as Record<string, unknown> | undefined;
  const side = (field: unknown) => typeof field === "number" && Number.isInteger(field) && field > 0 && field <= 20_000 ? field : undefined;
  const width = side(viewport?.width), height = side(viewport?.height);
  if (width === undefined || height === undefined || !finite(note.pageTime) || note.pageTime < 0) return undefined;
  if (!Array.isArray(note.shapes) || note.shapes.length > MAX_SHAPES || !Array.isArray(note.inputs) || note.inputs.length > MAX_INPUTS) return undefined;
  const shapes = note.shapes.map(shape);
  if (shapes.some((entry) => !entry)) return undefined;
  const text = note.text.trim();
  if (!text && !shapes.length) return null;
  // Inputs are evidence, not the note: one that can't be read is left out.
  const inputs = note.inputs.map(input).filter((entry): entry is PlaytestNoteInput => !!entry);
  let state: unknown;
  if (note.state !== undefined) {
    const json = JSON.stringify(note.state);
    if (json !== undefined && Buffer.byteLength(json) <= MAX_STATE_BYTES) state = note.state;
  }
  return {
    text,
    path: typeof pagePath === "string" ? previewPagePath(pagePath.slice(0, 2_000)) : "/",
    viewport: { width, height },
    pageTime: Math.round(note.pageTime * 100) / 100,
    ...(note.frameTime !== undefined && (note.frameTime as number) < 0 ? { frameTime: Math.round((note.frameTime as number) * 1000) / 1000 } : {}),
    shapes: shapes as PlaytestNoteShape[],
    inputs,
    ...(state !== undefined ? { state } : {}),
    frame,
    ...(sketch ? { sketch } : {}),
    ...(leadup ? { leadup } : {}),
  };
}

function noteId(date: Date): string {
  const two = (value: number) => String(value).padStart(2, "0");
  const day = `${date.getFullYear()}${two(date.getMonth() + 1)}${two(date.getDate())}`;
  const time = `${two(date.getHours())}${two(date.getMinutes())}${two(date.getSeconds())}`;
  return `${day}-${time}-${randomBytes(3).toString("hex").slice(0, 4)}`;
}

const extension = (image: PlaytestNoteImage) => image.mediaType === "image/png" ? "png" : "jpg";

/**
 * A note read back from its file, which an agent may have edited: only the
 * parts the panel needs are required, and a status it doesn't know is "open".
 */
function readNote(id: string, value: unknown): PlaytestNote | undefined {
  if (!value || typeof value !== "object") return undefined;
  const note = value as Partial<PlaytestNote>;
  if (typeof note.text !== "string" || typeof note.createdAt !== "string" || !note.images || typeof note.images.frame !== "string") return undefined;
  return {
    ...(note as PlaytestNote),
    id,
    status: note.status === "done" ? "done" : "open",
    shapes: Array.isArray(note.shapes) ? note.shapes : [],
    inputs: Array.isArray(note.inputs) ? note.inputs : [],
  };
}

/** The playtest notes in each project's `.ohmygame/local/notes/`. */
export class PlaytestNotes {
  readonly #lastPageNote = new Map<string, number>();
  /** Notes the editor asked to attach to its next message, each handed over once. */
  readonly #forChat = new Map<string, Set<string>>();

  async #directory(project: Project): Promise<string> {
    // Nothing is read or written through a link out of the project.
    if (!(await realFolders(project.workspacePath, PLAYTEST_NOTES_DIRECTORY))) throw new PlaytestNoteError("The notes folder must be a folder in the project, not a link.");
    return path.join(project.workspacePath, PLAYTEST_NOTES_DIRECTORY);
  }

  async #ids(directory: string): Promise<string[]> {
    const entries = await readdir(directory, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return [];
      throw error;
    });
    return entries.filter((entry) => entry.isDirectory() && ID.test(entry.name)).map((entry) => entry.name);
  }

  async save(
    project: Project,
    report: PlaytestNoteReport,
    context: { diagnostics?: PreviewDiagnostic[]; tuning?: Record<string, GameTuningScalar>; fromPage: boolean; now?: Date; from?: PlaytestNote["from"] },
  ): Promise<PlaytestNote> {
    const now = context.now ?? new Date();
    if (context.fromPage) {
      const last = this.#lastPageNote.get(project.id);
      if (last !== undefined && now.getTime() - last < MIN_PAGE_INTERVAL_MS) throw new PlaytestNoteError("Notes are coming too fast.");
      this.#lastPageNote.set(project.id, now.getTime());
    }
    const directory = await this.#directory(project);
    if ((await this.#ids(directory)).length >= MAX_PLAYTEST_NOTES) throw new PlaytestNoteError(`The project already has ${MAX_PLAYTEST_NOTES} notes; delete some first.`);
    const id = noteId(now);
    const folder = path.join(directory, id);
    await mkdir(folder, { recursive: true });
    const images: PlaytestNote["images"] = { frame: `frame.${extension(report.frame)}` };
    await writeFile(path.join(folder, images.frame), report.frame.data);
    if (report.sketch) {
      images.sketch = `sketch.${extension(report.sketch)}`;
      await writeFile(path.join(folder, images.sketch), report.sketch.data);
    }
    if (report.leadup) {
      images.leadup = `leadup.${extension(report.leadup)}`;
      await writeFile(path.join(folder, images.leadup), report.leadup.data);
    }
    const note: PlaytestNote = {
      id,
      createdAt: now.toISOString(),
      status: "open",
      text: report.text,
      path: report.path,
      viewport: report.viewport,
      pageTime: report.pageTime,
      ...(report.frameTime !== undefined ? { frameTime: report.frameTime } : {}),
      shapes: report.shapes,
      inputs: report.inputs,
      ...(report.state !== undefined ? { state: report.state } : {}),
      ...(context.diagnostics?.length ? { diagnostics: context.diagnostics.slice(0, 10) } : {}),
      ...(context.tuning && Object.keys(context.tuning).length ? { tuning: context.tuning } : {}),
      images,
      ...(context.from ? { from: context.from } : {}),
    };
    await this.#write(folder, note);
    return note;
  }

  async #write(folder: string, note: PlaytestNote): Promise<void> {
    const temporary = path.join(folder, `.note-${randomBytes(4).toString("hex")}.json`);
    await writeFile(temporary, `${JSON.stringify(note, null, 2)}\n`);
    await rename(temporary, path.join(folder, "note.json"));
  }

  async #read(directory: string, id: string): Promise<PlaytestNote | undefined> {
    try {
      return readNote(id, JSON.parse(await readFile(path.join(directory, id, "note.json"), "utf8")));
    } catch {
      return undefined;
    }
  }

  /** The project's notes, newest first. */
  async list(project: Project): Promise<PlaytestNote[]> {
    const directory = await this.#directory(project);
    const notes = await Promise.all((await this.#ids(directory)).map((id) => this.#read(directory, id)));
    return notes.filter((note): note is PlaytestNote => !!note).sort((a, b) => b.id.localeCompare(a.id));
  }

  async get(project: Project, id: string): Promise<PlaytestNote | undefined> {
    if (!ID.test(id)) return undefined;
    return this.#read(await this.#directory(project), id);
  }

  async update(project: Project, id: string, changes: { status?: PlaytestNote["status"]; text?: string }): Promise<PlaytestNote | undefined> {
    if (!ID.test(id)) return undefined;
    const directory = await this.#directory(project);
    const note = await this.#read(directory, id);
    if (!note) return undefined;
    const next = { ...note, ...(changes.status ? { status: changes.status } : {}), ...(changes.text !== undefined ? { text: changes.text.trim().slice(0, MAX_TEXT) } : {}) };
    await this.#write(path.join(directory, id), next);
    return next;
  }

  async remove(project: Project, id: string): Promise<boolean> {
    if (!ID.test(id)) return false;
    const directory = await this.#directory(project);
    if (!(await this.#read(directory, id))) return false;
    await rm(path.join(directory, id), { recursive: true, force: true });
    this.#forChat.get(project.id)?.delete(id);
    return true;
  }

  async image(project: Project, id: string, name: string): Promise<{ data: Buffer; mediaType: PlaytestNoteImage["mediaType"] } | undefined> {
    if (!ID.test(id) || !IMAGE_NAME.test(name)) return undefined;
    const directory = await this.#directory(project);
    try {
      const data = await readFile(path.join(directory, id, name));
      return { data, mediaType: name.endsWith(".png") ? "image/png" : "image/jpeg" };
    } catch {
      return undefined;
    }
  }

  /** Keeps a note for the editor to attach once: events are replayed, so the event alone can't say so. */
  markForChat(projectId: string, id: string): void {
    const waiting = this.#forChat.get(projectId) ?? new Set<string>();
    waiting.add(id);
    for (const old of [...waiting].slice(0, Math.max(0, waiting.size - 4))) waiting.delete(old);
    this.#forChat.set(projectId, waiting);
  }

  takeForChat(projectId: string, id: string): boolean {
    return this.#forChat.get(projectId)?.delete(id) ?? false;
  }

  forget(projectId: string): void {
    this.#forChat.delete(projectId);
    this.#lastPageNote.delete(projectId);
  }
}
