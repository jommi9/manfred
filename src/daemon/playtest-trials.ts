import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { ProjectState } from "../shared/contracts.js";
import { PLAYTEST_TRIALS, type PlaytestTrial, type PlaytestTrialVerdict } from "../shared/playtest-trials.js";
import { PLAYTEST_MOMENTS_DIRECTORY } from "../shared/project-layout.js";
import { PlaytestNotes } from "./playtest-notes.js";
import { realFolders } from "./project-layout.js";

/** Every use of an ability on trial, one JSON object a line, in the app's data folder. */
export const PLAYTEST_TRIALS_FILE = "playtest-trials.jsonl";
/** What an ability has to show before a person is asked to keep it. */
export const TRIAL_BAR = { playtests: 5, games: 2, useful: 0.8 } as const;

export interface PlaytestTrialRecord {
  at: string;
  session: string;
  game: string;
  trial: PlaytestTrial;
  event: "used" | "failed" | "judged";
  useful?: boolean;
  /** Why it did or didn't help, or how it failed. */
  why?: string;
}

export interface PlaytestTrialStanding {
  trial: PlaytestTrial;
  /** Playtests that used it, and how many of those said whether it helped. */
  playtests: number;
  judged: number;
  useful: number;
  /** Games among the judged playtests. */
  games: number;
  failures: number;
  status: "unused" | "testing" | "ready to keep" | "consider dropping";
  reasons: { useful: boolean; why: string }[];
}

type Project = Pick<ProjectState, "id" | "name" | "workspacePath">;

/** One project's record of abilities on trial, and the moments its playtests saved. */
export class PlaytestTrials {
  readonly #file: string;
  readonly #notes = new PlaytestNotes();

  constructor(dataDirectory: string, private readonly project: Project) {
    this.#file = path.join(dataDirectory, PLAYTEST_TRIALS_FILE);
  }

  /** A record that can't be written must not stop the playtest. */
  async record(entries: Pick<PlaytestTrialRecord, "session" | "trial" | "event" | "useful" | "why">[]): Promise<void> {
    if (!entries.length) return;
    const at = new Date().toISOString();
    const lines = entries.map((entry) => JSON.stringify({ at, game: this.project.name || this.project.id, ...entry, ...(entry.why ? { why: entry.why.slice(0, 500) } : {}) }));
    await mkdir(path.dirname(this.#file), { recursive: true })
      .then(() => appendFile(this.#file, `${lines.join("\n")}\n`))
      .catch((cause: unknown) => console.warn("Could not record an ability on trial", cause));
  }

  /** The abilities a playtest used without saying whether they helped. */
  async unjudged(session: string): Promise<PlaytestTrial[]> {
    // A record that can't be read must not keep a session open.
    const mine = (await readTrialRecords(this.#file).catch(() => [])).filter((record) => record.session === session);
    return PLAYTEST_TRIALS.filter((trial) => mine.some((record) => record.trial === trial && record.event === "used")
      && !mine.some((record) => record.trial === trial && record.event === "judged"));
  }

  async judge(session: string, verdicts: PlaytestTrialVerdict[]): Promise<PlaytestTrialStanding[]> {
    const open = await this.unjudged(session);
    const taken = verdicts.filter(({ trial }, index) => open.includes(trial) && verdicts.findIndex((other) => other.trial === trial) === index);
    await this.record(taken.map(({ trial, useful, why }) => ({ session, trial, event: "judged", useful, why })));
    const standings = trialStandings(await readTrialRecords(this.#file).catch(() => []));
    return standings.filter(({ trial }) => taken.some((verdict) => verdict.trial === trial));
  }

  /** A saved moment, or a playtest note's state as `note:<id>`. */
  async moment(name: string): Promise<unknown> {
    if (name.startsWith("note:")) {
      const note = await this.#notes.get(this.project, name.slice(5));
      if (note && note.state === undefined) throw new Error(`Note ${name.slice(5)} has no game state`);
      return note?.state;
    }
    const text = await readFile(path.join(await this.#moments(), `${name}.json`), "utf8").catch(() => undefined);
    if (text === undefined) return undefined;
    try { return (JSON.parse(text) as { state?: unknown }).state; } catch { throw new Error(`The saved moment ${name} can't be read`); }
  }

  async saveMoment(name: string, state: unknown): Promise<void> {
    await writeFile(path.join(await this.#moments(), `${name}.json`), `${JSON.stringify({ savedAt: new Date().toISOString(), state })}\n`);
  }

  async #moments(): Promise<string> {
    const directory = path.join(this.project.workspacePath, PLAYTEST_MOMENTS_DIRECTORY);
    if (!await realFolders(this.project.workspacePath, PLAYTEST_MOMENTS_DIRECTORY)) throw new Error("The project's moments folder is a link to somewhere else");
    await mkdir(directory, { recursive: true });
    return directory;
  }
}

/** The records in a file; lines that can't be read are left out, never rewritten. */
export async function readTrialRecords(file: string): Promise<PlaytestTrialRecord[]> {
  const text = await readFile(file, "utf8").catch((cause: NodeJS.ErrnoException) => {
    if (cause.code === "ENOENT") return "";
    throw cause;
  });
  return text.split("\n").flatMap((line) => {
    if (!line.trim()) return [];
    try {
      const record = JSON.parse(line) as PlaytestTrialRecord;
      return PLAYTEST_TRIALS.includes(record.trial) && typeof record.session === "string" ? [record] : [];
    } catch { return []; }
  });
}

/** How each ability is doing against `TRIAL_BAR`. It only advises: a person decides. */
export function trialStandings(records: PlaytestTrialRecord[]): PlaytestTrialStanding[] {
  return PLAYTEST_TRIALS.map((trial) => {
    const mine = records.filter((record) => record.trial === trial);
    const judged = mine.filter((record) => record.event === "judged");
    const useful = judged.filter((record) => record.useful === true).length;
    const playtests = new Set(mine.filter((record) => record.event === "used").map((record) => record.session)).size;
    const games = new Set(judged.map((record) => record.game)).size;
    const enough = judged.length >= TRIAL_BAR.playtests;
    const status = !playtests ? "unused"
      : enough && useful / judged.length < 0.5 ? "consider dropping"
      : enough && games >= TRIAL_BAR.games && useful / judged.length >= TRIAL_BAR.useful ? "ready to keep"
      : "testing";
    return {
      trial, playtests, judged: judged.length, useful, games, status,
      failures: mine.filter((record) => record.event === "failed").length,
      reasons: judged.map((record) => ({ useful: record.useful === true, why: record.why ?? "" })),
    };
  });
}
