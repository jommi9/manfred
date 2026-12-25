/** `checkMenus` of `game_use`, on trial as `menus`; see docs/runtime.md#abilities-on-trial. */
export const MENU_CHECK_DEFAULT_SECONDS = 90;
export const MENU_CHECK_MAX_SECONDS = 180;
/** What one check may take beyond its own time: the last load, and leaving the game as it was. */
export const MENU_CHECK_GRACE_MS = 60_000;
export const MENU_CHECK_MAX_SCREENS = 25;
export const MENU_CHECK_MAX_PICTURES = 8;

export type MenuProblemKind =
  | "error" | "nothing" | "no way back" | "escape"
  | "covered" | "off screen" | "cut off" | "too small" | "missing" | "not made for phones"
  | "keyboard" | "typing" | "not kept" | "pressed twice" | "stopped answering";

export interface MenuProblem {
  kind: MenuProblemKind;
  /** Screens by id, from 1. */
  screen: number;
  /** The buttons it is about, by name. */
  controls?: string[];
  /** The window it was seen in, when it isn't the desktop one. */
  size?: string;
  detail: string;
  /** False when it may be meant, or can't be told from the page: look before calling it a bug. */
  sure: boolean;
}

export interface MenuScreen {
  id: number;
  heading?: string;
  /** What to press from the first screen to get here. */
  route: string[];
  controls: string[];
  /** Where pressing each button led, by screen id; a button that stays on the screen is left out. */
  leadsTo: Record<string, number>;
  /** What the check couldn't do here. */
  note?: string;
}

export interface MenuReport {
  screens: MenuScreen[];
  problems: MenuProblem[];
  pressed: number;
  /** Buttons it left alone, and why. */
  notPressed: { screen: number; controls: string[]; why: string }[];
  /** Said when time or the screen limit ran out first. */
  unfinished?: string;
  seconds: number;
}

/** A screen as it first looked, scaled down. */
export interface MenuPicture { screen: number; mediaType: "image/jpeg"; data: string }
