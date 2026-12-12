import { randomBytes } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import type { AgentPanel, PlaytestNote, ProjectState } from "../shared/contracts.js";
import type { GameTuningItem, GameTuningScalar } from "../shared/game-tuning.js";
import {
  PLAYTEST_LINK_FILE,
  PLAYTEST_LINK_NOTES,
  PLAYTEST_LINK_PANELS,
  PLAYTEST_LINK_SCRIPT,
  playtestLinkOptions,
  playtestName,
  playtestQuestion,
  type PlaytestHostState,
  type PlaytestLink,
  type PlaytestLinkOptions,
  type PlaytestLinkPull,
  type PlaytestLinkState,
  type PlaytestShareable,
} from "../shared/playtest-link.js";
import { previewDiagnostic, type PreviewDiagnostic } from "../shared/preview-diagnostics.js";
import { PROJECT_LOCAL_DIRECTORY } from "../shared/project-layout.js";
import { mapConcurrent } from "./map-concurrent.js";
import { PlaytestNoteError, playtestNoteReport, type PlaytestNotes } from "./playtest-notes.js";
import { previewBridgeScript } from "./preview-proxy.js";
import { realFolders } from "./project-layout.js";

// A playtest link is the game as it builds, on a small host the person owns, with the note card
// in it: a friend opens the link, plays, and leaves notes there. The app brings those notes into
// the project's own notes, where they wait like the person's until they are sent to the chat.
// See src/playtest-host/worker.ts for the host and docs/playtest-links.md.

const HOST_NAME = "ohmygame-playtest";
const MAX_FILES = 2_000;
const MAX_FILE_BYTES = 100 * 1024 * 1024;
const UPLOADS_AT_ONCE = 6;
/** Notes one check brings in; the rest wait for the next. */
const MAX_PULL = 200;
/** Ids of notes already brought in, kept so a note the host couldn't forget isn't kept twice. */
const MAX_REMEMBERED = 500;

type Project = Pick<ProjectState, "id" | "name" | "workspacePath">;

export class PlaytestLinkError extends Error {
  constructor(message: string, readonly statusCode = 409) {
    super(message);
  }
}

interface HostCredentials {
  url: string;
  key: string;
}

/** The address of a playtest host: https, or this computer for trying it out. */
export function playtestHostUrl(value: unknown): string {
  let url: URL;
  try {
    url = new URL(typeof value === "string" ? value.trim() : "");
  } catch {
    throw new PlaytestLinkError("Enter the playtest host's address, like https://playtest.example.workers.dev", 400);
  }
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) throw new PlaytestLinkError("The playtest host's address must start with https://", 400);
  if (url.username || url.password) throw new PlaytestLinkError("The playtest host's address can't hold a password", 400);
  return url.origin;
}

async function hostRequest(fetcher: typeof fetch, host: HostCredentials, method: string, pathname: string, body?: Buffer | string, timeout = 60_000): Promise<Response> {
  let response: Response;
  try {
    response = await fetcher(`${host.url}${pathname}`, {
      method,
      headers: { authorization: `Bearer ${host.key}`, ...(body === undefined ? {} : { "content-type": typeof body === "string" ? "application/json" : "application/octet-stream" }) },
      ...(body === undefined ? {} : { body: body as BodyInit }),
      signal: AbortSignal.timeout(timeout),
    });
  } catch {
    throw new PlaytestLinkError("The playtest host can't be reached. Check the connection and the host's address.", 502);
  }
  if (response.status === 401) throw new PlaytestLinkError("The playtest host refused the key.", 502);
  return response;
}

async function hostError(response: Response, fallback: string): Promise<PlaytestLinkError> {
  const text = await response.json().then((value: { error?: unknown }) => typeof value?.error === "string" ? value.error.slice(0, 200) : "", () => "");
  return new PlaytestLinkError(text ? `${fallback}: ${text}` : fallback, 502);
}

/** The playtest host the person set up, kept with the app's other keys. */
export class PlaytestHostSettings {
  readonly #filePath: string;
  #host: HostCredentials | undefined;

  constructor(dataDirectory: string, private readonly fetcher: typeof fetch = globalThis.fetch) {
    this.#filePath = path.join(dataDirectory, "playtest-host.json");
  }

  async load(): Promise<void> {
    try {
      const value = JSON.parse(await readFile(this.#filePath, "utf8")) as { version?: unknown; url?: unknown; key?: unknown };
      this.#host = value.version === 1 && typeof value.url === "string" && typeof value.key === "string" ? { url: value.url, key: value.key } : undefined;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT" && !(error instanceof SyntaxError)) throw error;
    }
  }

  get(): PlaytestHostState {
    return this.#host ? { configured: true, url: this.#host.url } : { configured: false };
  }

  credentials(): HostCredentials | undefined {
    return this.#host;
  }

  /** Keeps the host once it has answered with this key, so a wrong address or key shows now and not at the first share. */
  async update(input: { url?: unknown; key?: unknown }): Promise<PlaytestHostState> {
    const url = playtestHostUrl(input.url);
    const key = typeof input.key === "string" ? input.key.trim() : "";
    if (key.length < 16 || key.length > 200 || !/^[\x21-\x7E]+$/.test(key)) throw new PlaytestLinkError("The key is the one the host was set up with: at least 16 letters and digits.", 400);
    const response = await hostRequest(this.fetcher, { url, key }, "GET", "/admin/ping", undefined, 15_000);
    const answer = response.ok ? await response.json().catch(() => undefined) as { host?: unknown } | undefined : undefined;
    if (answer?.host !== HOST_NAME) throw new PlaytestLinkError("That address didn't answer like a playtest host.", 502);
    await mkdir(path.dirname(this.#filePath), { recursive: true });
    const temporary = `${this.#filePath}.tmp`;
    await writeFile(temporary, `${JSON.stringify({ version: 1, url, key })}\n`, { encoding: "utf8", mode: 0o600 });
    await rename(temporary, this.#filePath);
    this.#host = { url, key };
    return this.get();
  }

  async clear(): Promise<PlaytestHostState> {
    await rm(this.#filePath, { force: true });
    this.#host = undefined;
    return this.get();
  }
}

interface LinkRecord extends PlaytestLink {
  version: 1;
  /** The host the link is on, which may no longer be the one in Settings. */
  host: string;
  id: string;
  imported: string[];
}

function readRecord(value: unknown): LinkRecord | undefined {
  const record = value as Partial<LinkRecord> | null;
  if (!record || typeof record !== "object" || record.version !== 1 || typeof record.host !== "string" || typeof record.id !== "string" || !/^[a-z0-9]{20,40}$/.test(record.id)
    || typeof record.url !== "string" || typeof record.createdAt !== "string" || typeof record.sharedAt !== "string" || typeof record.build !== "string") return undefined;
  return {
    ...(record as LinkRecord),
    ...(record.options ? { options: playtestLinkOptions(record.options) } : {}),
    received: typeof record.received === "number" && record.received >= 0 ? record.received : 0,
    imported: Array.isArray(record.imported) ? record.imported.filter((id): id is string => typeof id === "string").slice(-MAX_REMEMBERED) : [],
  };
}

const publicLink = ({ url, createdAt, sharedAt, build, received, checkedAt, options }: LinkRecord): PlaytestLink => ({ url, createdAt, sharedAt, build, received, ...(checkedAt ? { checkedAt } : {}), ...(options ? { options } : {}) });

/** Tuning values a friend changed, as their note says them: ids and plain values only. */
function friendTuning(value: unknown): Record<string, GameTuningScalar> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const entries = Object.entries(value).filter(([id, item]) => /^[A-Za-z][A-Za-z0-9_.-]{0,99}$/.test(id) && (typeof item === "boolean" || (typeof item === "number" && Number.isFinite(item)))).slice(0, 100);
  return entries.length ? Object.fromEntries(entries) as Record<string, GameTuningScalar> : undefined;
}

function buildId(date: Date): string {
  const two = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}${two(date.getMonth() + 1)}${two(date.getDate())}-${two(date.getHours())}${two(date.getMinutes())}${two(date.getSeconds())}`;
}

async function filesIn(root: string, relative = ""): Promise<string[]> {
  const files: string[] = [];
  for (const entry of (await readdir(path.join(root, relative), { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
    const child = relative ? `${relative}/${entry.name}` : entry.name;
    if (entry.isDirectory()) files.push(...await filesIn(root, child));
    else if (entry.isFile()) files.push(child);
  }
  return files;
}

/** A page of the shared game with the note card's script first, so it wraps the frames the game asks for. */
export function withPlaytestScript(html: string, linkId: string): string {
  const script = `<script src="/p/${linkId}/${PLAYTEST_LINK_SCRIPT}"></script>`;
  return /<head(?:\s[^>]*)?>/i.test(html) ? html.replace(/<head(?:\s[^>]*)?>/i, (head) => `${head}${script}`) : `${script}${html}`;
}

/** What goes along with a shared game, beside the note card. */
export interface PlaytestLinkExtras {
  /** False leaves out the Feedback button and F1. */
  feedback?: boolean;
  question?: string;
  /** The saved values friends may change in their browser. */
  tuning?: GameTuningItem[];
  /** Panels uploaded beside the game, under PLAYTEST_LINK_PANELS. */
  panels?: { id: string; title: string }[];
}

/** The script a shared game runs: the preview's bridge with no editor behind it. */
export function playtestLinkScript(linkId: string, build?: string, extras: PlaytestLinkExtras = {}): string {
  const root = `/p/${linkId}/`;
  return previewBridgeScript(0, undefined, {
    notes: `${root}${PLAYTEST_LINK_NOTES}`,
    root,
    ...(build ? { build } : {}),
    ...(extras.feedback === false ? { feedback: false } : {}),
    ...(extras.question ? { question: extras.question } : {}),
    ...(extras.tuning?.length ? { tuning: extras.tuning } : {}),
    ...(extras.panels?.length ? { panels: extras.panels } : {}),
  });
}

/** Where a project's tuning values and panels come from. */
export interface PlaytestLinkSources {
  tuning(project: Project): Promise<GameTuningItem[]>;
  panels: {
    list(project: Project): Promise<AgentPanel[]>;
    readHtml(project: Project, panelId: string): Promise<{ panel: AgentPanel; html: string } | undefined>;
  };
}

/** A panel that sends anything to the game can change it; one that only listens only shows things. */
const changesGame = (html: string) => /\bsendToGame\b/.test(html);

export class PlaytestLinks {
  readonly #busy = new Set<string>();

  constructor(private readonly host: PlaytestHostSettings, private readonly fetcher: typeof fetch = globalThis.fetch, private readonly sources?: PlaytestLinkSources) {}

  async #file(project: Project): Promise<string> {
    if (!(await realFolders(project.workspacePath, PROJECT_LOCAL_DIRECTORY))) throw new PlaytestLinkError("The project's local folder must be a folder in the project, not a link.");
    return path.join(project.workspacePath, ...PLAYTEST_LINK_FILE.split("/"));
  }

  async #read(project: Project): Promise<LinkRecord | undefined> {
    try {
      return readRecord(JSON.parse(await readFile(await this.#file(project), "utf8")));
    } catch (error) {
      if (error instanceof PlaytestLinkError) throw error;
      return undefined;
    }
  }

  async #write(project: Project, record: LinkRecord): Promise<void> {
    const file = await this.#file(project);
    await mkdir(path.dirname(file), { recursive: true });
    const temporary = `${file}.${randomBytes(4).toString("hex")}.tmp`;
    await writeFile(temporary, `${JSON.stringify(record, null, 2)}\n`);
    await rename(temporary, file);
  }

  /** One upload or check per project at a time. */
  async #alone<T>(project: Project, action: () => Promise<T>): Promise<T> {
    if (this.#busy.has(project.id)) throw new PlaytestLinkError("The playtest link is busy. Try again in a moment.");
    this.#busy.add(project.id);
    try {
      return await action();
    } finally {
      this.#busy.delete(project.id);
    }
  }

  #credentials(record?: LinkRecord): HostCredentials {
    const host = this.host.credentials();
    if (!host) throw new PlaytestLinkError("Set up a playtest host first.");
    if (record && record.host !== host.url) throw new PlaytestLinkError("This link is on a playtest host that is no longer set up. Share the game again to make a new link.");
    return host;
  }

  async get(project: Project): Promise<PlaytestLink | undefined> {
    const record = await this.#read(project);
    return record ? publicLink(record) : undefined;
  }

  /** What the project has that could go along with its game. */
  async shareable(project: Project): Promise<PlaytestShareable> {
    if (!this.sources) return { tuning: 0, panels: [] };
    const [tuning, listed] = await Promise.all([this.sources.tuning(project).catch(() => []), this.sources.panels.list(project).catch(() => [])]);
    const panels = await Promise.all(listed.map(async (panel) => {
      const read = await this.sources!.panels.readHtml(project, panel.id).catch(() => undefined);
      return { id: panel.id, title: panel.title, ...(panel.description ? { description: panel.description } : {}), changesGame: read ? changesGame(read.html) : true };
    }));
    return { tuning: tuning.length, panels };
  }

  /** The link, what can go along with the game, and the options the next upload starts from. */
  async state(project: Project): Promise<Omit<PlaytestLinkState, "host">> {
    const [link, shareable] = await Promise.all([this.get(project), this.shareable(project)]);
    // Tuning goes along by default when the game has values to tune.
    const options = link?.options ?? playtestLinkOptions({}, { notes: true, tuning: shareable.tuning > 0, panels: [] });
    return { ...(link ? { link } : {}), options, shareable };
  }

  /**
   * Uploads the game built in `folder` and points the project's link at it. The link stays the
   * same from one upload to the next, like a published game's, unless the host has changed.
   */
  share(project: Project, folder: string, now = new Date(), chosen?: PlaytestLinkOptions): Promise<PlaytestLink> {
    return this.#alone(project, async () => {
      const host = this.#credentials();
      const before = await this.#read(project);
      const reuse = before?.host === host.url ? before : undefined;
      const id = reuse?.id ?? randomBytes(16).toString("hex");
      const files = await filesIn(folder);
      if (!files.includes("index.html")) throw new PlaytestLinkError("The game's build has no index.html to share.");
      if (files.length > MAX_FILES) throw new PlaytestLinkError(`The game's build has more than ${MAX_FILES} files.`);
      const build = buildId(now);
      const options = playtestLinkOptions(chosen ?? reuse?.options ?? {});
      const tuning = options.tuning && this.sources ? await this.sources.tuning(project) : [];
      const panels: { id: string; title: string; html: string }[] = [];
      for (const id of options.panels) {
        const read = this.sources ? await this.sources.panels.readHtml(project, id) : undefined;
        if (!read) throw new PlaytestLinkError(`The panel "${id}" is gone. Choose the panels again.`);
        panels.push({ id, title: read.panel.title, html: read.html });
      }
      const upload = async (file: string, data: Buffer) => {
        const response = await hostRequest(this.fetcher, host, "PUT", `/admin/links/${id}/builds/${build}/files/${file.split("/").map(encodeURIComponent).join("/")}`, data, 10 * 60_000);
        if (!response.ok) throw await hostError(response, `The playtest host didn't take ${file}`);
      };
      await mapConcurrent(files, UPLOADS_AT_ONCE, async (file) => {
        const source = path.join(folder, ...file.split("/"));
        if ((await stat(source)).size > MAX_FILE_BYTES) throw new PlaytestLinkError(`${file} is larger than a playtest link can hold (100 MB).`);
        const data = await readFile(source);
        await upload(file, /\.html?$/i.test(file) ? Buffer.from(withPlaytestScript(data.toString("utf8"), id)) : data);
      });
      // The script names its upload, so a note says which version of the game it is about.
      // Panels sit beside the game and run in a frame of their own, talking only to the game's page.
      for (const panel of panels) await upload(`${PLAYTEST_LINK_PANELS}/${panel.id}.html`, Buffer.from(panel.html));
      await upload(PLAYTEST_LINK_SCRIPT, Buffer.from(playtestLinkScript(id, build, {
        feedback: options.notes,
        ...(options.question ? { question: options.question } : {}),
        tuning,
        panels: panels.map(({ id: panelId, title }) => ({ id: panelId, title })),
      })));
      // The link changes over to this upload only now, when all of it is there.
      const response = await hostRequest(this.fetcher, host, "PUT", `/admin/links/${id}`, JSON.stringify({ title: project.name, build }));
      if (!response.ok) throw await hostError(response, "The playtest host didn't make the link");
      const at = now.toISOString();
      const record: LinkRecord = {
        version: 1,
        host: host.url,
        id,
        url: `${host.url}/p/${id}/`,
        createdAt: reuse?.createdAt ?? at,
        sharedAt: at,
        build,
        received: reuse?.received ?? 0,
        ...(reuse?.checkedAt ? { checkedAt: reuse.checkedAt } : {}),
        imported: reuse?.imported ?? [],
        options,
      };
      await this.#write(project, record);
      return publicLink(record);
    });
  }

  /** Takes the game and any notes still on the host away, and forgets the link. */
  end(project: Project): Promise<void> {
    return this.#alone(project, async () => {
      const record = await this.#read(project);
      if (!record) return;
      // A link on a host that is no longer set up can only be forgotten here.
      if (this.host.credentials()?.url === record.host) {
        const response = await hostRequest(this.fetcher, this.#credentials(record), "DELETE", `/admin/links/${record.id}`);
        if (!response.ok) throw await hostError(response, "The playtest host couldn't end the link");
      }
      await rm(await this.#file(project), { force: true });
    });
  }

  /**
   * Brings the notes friends left into the project's notes. Each is checked like a note from
   * the preview, since anyone with the link wrote it, and leaves the host once it is kept.
   */
  pull(project: Project, notes: PlaytestNotes, now = new Date()): Promise<PlaytestLinkPull> {
    return this.#alone(project, async () => {
      const record = await this.#read(project);
      if (!record) throw new PlaytestLinkError("This project has no playtest link.", 404);
      const host = this.#credentials(record);
      const listing = await hostRequest(this.fetcher, host, "GET", `/admin/links/${record.id}/notes`);
      if (listing.status === 404) throw new PlaytestLinkError("The playtest host no longer has this link. Share the game again to make a new one.");
      if (!listing.ok) throw await hostError(listing, "The playtest host couldn't list the notes");
      const listed = ((await listing.json()) as { notes?: { id?: unknown }[] }).notes ?? [];
      const ids = listed.map((entry) => entry.id).filter((id): id is string => typeof id === "string" && /^[a-z0-9-]{1,40}$/.test(id));
      const forget = (id: string) => hostRequest(this.fetcher, host, "DELETE", `/admin/links/${record.id}/notes/${id}`).catch(() => undefined);
      let imported = 0;
      let handled = 0;
      for (const id of ids.slice(0, MAX_PULL)) {
        if (record.imported.includes(id)) {
          await forget(id);
          handled += 1;
          continue;
        }
        const response = await hostRequest(this.fetcher, host, "GET", `/admin/links/${record.id}/notes/${id}`);
        if (!response.ok) break;
        // The host keeps a note as the page sent it, under an id that starts with when it came.
        const stored = await response.json().catch(() => undefined) as Record<string, unknown> | undefined;
        const sent = stored && typeof stored === "object" && !Array.isArray(stored) ? stored : undefined;
        const arrived = Number.parseInt(id.split("-")[0], 36);
        // The link's own address is the way in to the game: the note keeps the page's path inside it, and no more.
        const inLink = (text: string) => text.split(record.url.slice(0, -1)).join("").split(`/p/${record.id}`).join("");
        const report = sent ? playtestNoteReport(sent, typeof sent.path === "string" ? inLink(sent.path) || "/" : sent.path) : undefined;
        if (report) {
          const received = Number.isFinite(arrived) && arrived > 0 && arrived <= now.getTime() + 60_000 ? new Date(arrived) : now;
          const sender = sent?.from && typeof sent.from === "object" ? sent.from as { name?: unknown; build?: unknown; question?: unknown } : {};
          const name = playtestName(sender.name);
          const question = playtestQuestion(sender.question);
          const from: NonNullable<PlaytestNote["from"]> = { ...(name ? { name } : {}), ...(typeof sender.build === "string" && /^[a-z0-9-]{1,40}$/.test(sender.build) ? { build: sender.build } : {}), ...(question ? { question } : {}) };
          // The values the friend moved in their own browser, if the link let them.
          const tuning = friendTuning(sent?.tuning);
          const diagnostics = (Array.isArray(sent?.diagnostics) ? sent.diagnostics : []).slice(0, 10).map(previewDiagnostic).filter((entry): entry is PreviewDiagnostic => !!entry)
            .map((entry) => ({ ...entry, message: inLink(entry.message) }));
          try {
            await notes.save(project, report, { diagnostics, ...(tuning ? { tuning } : {}), fromPage: false, now: Number.isNaN(received.getTime()) ? now : received, from });
          } catch (error) {
            // The project has no room: the rest stay on the host until some notes are dealt with.
            if (error instanceof PlaytestNoteError) break;
            throw error;
          }
          imported += 1;
          record.imported = [...record.imported, id].slice(-MAX_REMEMBERED);
          record.received += 1;
          await this.#write(project, record);
        }
        // A note that can't be read is nobody's: it goes too.
        await forget(id);
        handled += 1;
      }
      record.checkedAt = now.toISOString();
      await this.#write(project, record);
      return { imported, waiting: ids.length - handled, link: publicLink(record) };
    });
  }
}
