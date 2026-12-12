/**
 * This fork's own names. Upstream's text says "OhMyGame" throughout; the UI's text passes through
 * `branded` once as it loads, so the strings stay upstream's and a merge from upstream stays small.
 */
export const APP_NAME = "Manfred";
/** The built-in agent, which upstream's text calls "OhMyGame's own agent". */
export const AGENT_NAME = "Aineko";
/** Whether the sidebar offers upstream's account sign-in. Off for now: nothing in this fork's loop needs it. */
export const SHOW_SIGN_IN = false;

const UPSTREAM_AGENT = /OhMyGame(?:['’]s (?:own )?agent| 内置的 agent| 的 agent)/g;
/** Messages about the name a coding agent is told, which really is upstream's ("ohmygame"). */
const UPSTREAM_KEY = /^identifyAsOhMyGame/;

/** A sentence written about upstream, as this fork shows it: every OhMyGame, its account and cloud included, reads Manfred. */
export function branded(text: string): string {
  return text.replace(UPSTREAM_AGENT, AGENT_NAME).replace(/OhMyGame/g, APP_NAME);
}

/** Every message of a locale, with its structure and keys kept. */
export function brandedMessages<T>(messages: T): T {
  if (typeof messages === "string") return branded(messages) as T;
  if (!messages || typeof messages !== "object") return messages;
  return Object.fromEntries(Object.entries(messages).map(([key, value]) =>
    [key, UPSTREAM_KEY.test(key) ? value : brandedMessages(value)])) as T;
}
