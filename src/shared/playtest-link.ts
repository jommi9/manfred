/** Where a shared game's script and inbox are, beside its files on the playtest host. */
export const PLAYTEST_LINK_SCRIPT = "__ohmygame_playtest__.js";
export const PLAYTEST_LINK_NOTES = "~notes";
/** The link's record in a project: this computer's, like its notes. */
export const PLAYTEST_LINK_FILE = ".ohmygame/local/playtest-link.json";
export const PLAYTEST_NAME_MAX_LENGTH = 40;
/** Where the panels that go along with a shared game are, beside its files. */
export const PLAYTEST_LINK_PANELS = "__ohmygame_playtest__/panels";
export const PLAYTEST_QUESTION_MAX_LENGTH = 200;

/** What friends get with the game, chosen when it is shared and kept with the link. */
export interface PlaytestLinkOptions {
  /** A Feedback button, and F1, to leave a note. */
  notes: boolean;
  /** The game's tuning values to change, in their own browser only. */
  tuning: boolean;
  /** Agent-built panels that go along, by id. */
  panels: string[];
  /** One line they read when they start and on the note card. */
  question?: string;
}

/** What a project has that could go along with its game. */
export interface PlaytestShareable {
  /** The saved values in its tuning file; 0 when it has none. */
  tuning: number;
  panels: { id: string; title: string; description?: string; changesGame: boolean }[];
}

/** The playtest host the app uploads to. Its key never leaves the daemon. */
export interface PlaytestHostState {
  configured: boolean;
  url?: string;
}

/** A project's playtest link, as the Notes panel shows it. */
export interface PlaytestLink {
  url: string;
  createdAt: string;
  /** When the game the link serves was last uploaded. */
  sharedAt: string;
  /** Names that upload, so a note says which version of the game it is about. */
  build: string;
  /** Friends' notes brought into the project so far. */
  received: number;
  checkedAt?: string;
  /** What friends got with the last upload. */
  options?: PlaytestLinkOptions;
}

export interface PlaytestLinkState {
  host: PlaytestHostState;
  link?: PlaytestLink;
  /** The link's options, or what a first share would start from. */
  options?: PlaytestLinkOptions;
  shareable?: PlaytestShareable;
}

export interface PlaytestLinkPull {
  /** Notes brought into the project by this check. */
  imported: number;
  /** Notes the host still holds, because the project has no room for them. */
  waiting: number;
  link: PlaytestLink;
}

/** A friend's name as a note keeps it: one short line. */
export function playtestName(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  // Control characters and line separators become spaces, so the name can't break out of its line.
  const plain = [...value.slice(0, 400)].map((character) => {
    const code = character.codePointAt(0)!;
    return code < 0x20 || code === 0x7f || code === 0x2028 || code === 0x2029 ? " " : character;
  }).join("");
  const name = plain.replace(/\s+/g, " ").trim().slice(0, PLAYTEST_NAME_MAX_LENGTH);
  return name || undefined;
}

/** A question for a shared game's players: one line. */
export function playtestQuestion(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const line = value.replace(/[\u0000-\u001f\u007f\u2028\u2029]/g, " ").replace(/\s+/g, " ").trim().slice(0, PLAYTEST_QUESTION_MAX_LENGTH);
  return line || undefined;
}

/** Options as a request or a link's record gives them: what can't be read is left at its default. */
export function playtestLinkOptions(value: unknown, defaults: PlaytestLinkOptions = { notes: true, tuning: false, panels: [] }): PlaytestLinkOptions {
  const input = value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
  const panels = Array.isArray(input.panels) ? input.panels.filter((id): id is string => typeof id === "string" && /^[a-z0-9][a-z0-9-]{0,63}$/.test(id)) : defaults.panels;
  const question = input.question === undefined ? defaults.question : playtestQuestion(input.question);
  return {
    notes: typeof input.notes === "boolean" ? input.notes : defaults.notes,
    tuning: typeof input.tuning === "boolean" ? input.tuning : defaults.tuning,
    panels: [...new Set(panels)].slice(0, 32),
    ...(question ? { question } : {}),
  };
}
