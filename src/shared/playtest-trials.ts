/**
 * Abilities of `game_use` that are on trial. Each is recorded every time a
 * playtest uses it, with whether it helped, and stays on trial until a person
 * decides to keep or remove it. See docs/runtime.md#abilities-on-trial.
 */
export const PLAYTEST_TRIALS = ["freeze", "hold", "moments", "playUntil", "menus"] as const;
export type PlaytestTrial = (typeof PLAYTEST_TRIALS)[number];

export const HOLD_MAX_KEYS = 6;
export const HOLD_MAX_MS = 5_000;
/** Below the 30 seconds one request to the desktop may take. */
export const PLAY_UNTIL_MAX_MS = 20_000;
export const PLAY_UNTIL_MAX_CONDITIONS = 5;
/** A state saved from a game, as text. */
export const MAX_MOMENT_BYTES = 256 * 1024;

export interface PlaytestPoint { x: number; y: number }

/** What `playUntil` waits for: `text` on the page, or a value in the game's state. */
export interface PlayUntilCondition {
  text?: string;
  /** A path into the game's state, such as `dragon.mode` or `player.pos.1`. */
  state?: string;
  equals?: string | number | boolean;
  not?: string | number | boolean;
  above?: number;
  below?: number;
  /** The value has stayed the same for this many milliseconds. */
  stillFor?: number;
}

export type PlaytestTrialAction =
  | { type: "hold"; milliseconds: number; keys?: string[]; drag?: { from: PlaytestPoint; to: PlaytestPoint } }
  | { type: "saveMoment"; name: string }
  /** `state` is filled in from the project's files; left out, the session saved the moment itself. */
  | { type: "goToMoment"; name: string; state?: unknown }
  | { type: "playUntil"; milliseconds: number; when?: PlayUntilCondition[]; keys?: string[] };

export interface PlayUntilResult {
  stopped: "condition" | "error" | "time";
  /** Which of `when`, from 0. */
  condition?: number;
  elapsedMs: number;
  /** The watched values when it stopped. */
  values?: Record<string, unknown>;
  /** Actions after this one that an error kept from running. */
  skipped?: number;
}

/** What the trials add to a session's snapshot. */
export interface PlaytestTrialReport {
  /** The game stands still until the next act. */
  frozen?: boolean;
  playUntil?: PlayUntilResult[];
  /** States to keep; the daemon stores them and only names reach the agent. */
  savedMoments?: { name: string; state: unknown }[];
}

export interface PlaytestTrialVerdict { trial: PlaytestTrial; useful: boolean; why: string }

/** The trial an action belongs to. */
export function actionTrial(type: string): PlaytestTrial | undefined {
  if (type === "hold") return "hold";
  if (type === "saveMoment" || type === "goToMoment") return "moments";
  if (type === "playUntil") return "playUntil";
  return undefined;
}
