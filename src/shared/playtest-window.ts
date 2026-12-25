import type { PlaytestWatchState } from "./playtest.js";

/** What the daemon in browser mode and the hidden window it starts for `game_use` say besides the requests. */
export type PlaytestWindowMessage =
  /** From the window: it takes requests now. */
  | { channel: "ohmygame:playtest-window-ready" }
  /** From the window: how many games are open changed. */
  | { channel: "ohmygame:playtest-window-state"; state: PlaytestWatchState }
  /** To the window, before any request: where recordings are saved. Sent rather than put in the environment, which others can read. */
  | { channel: "ohmygame:playtest-window-daemon"; url: string; token?: string };

/** Where the window keeps Chromium's own files. */
export const PLAYTEST_WINDOW_DATA_ENV = "OHMYGAME_PLAYTEST_WINDOW_DATA";
