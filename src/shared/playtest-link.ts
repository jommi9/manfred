/** Where a shared game's script and inbox are, beside its files on the playtest host. */
export const PLAYTEST_LINK_SCRIPT = "__ohmygame_playtest__.js";
export const PLAYTEST_LINK_NOTES = "~notes";
/** The link's record in a project: this computer's, like its notes. */
export const PLAYTEST_LINK_FILE = ".ohmygame/local/playtest-link.json";
export const PLAYTEST_NAME_MAX_LENGTH = 40;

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
}

export interface PlaytestLinkState {
  host: PlaytestHostState;
  link?: PlaytestLink;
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
