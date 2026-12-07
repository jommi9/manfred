/**
 * This fork's own names. Upstream's text says "OhMyGame" throughout; the UI's text passes through
 * `branded` once as it loads, so the strings stay upstream's and a merge from upstream stays small.
 */
export const APP_NAME = "Manfred";
/** The built-in agent, which upstream's text calls "OhMyGame's own agent". */
export const AGENT_NAME = "Aineko";

/** The account, cloud, community and plugin market are still upstream's services, under their own name. */
const UPSTREAM_SERVICE = /^(?: Cloud| account| community| mirror| creator|['’]s own (?:plugins|index)| ?(?:账号|账户|社区|镜像|创作者))/;
const UPSTREAM_AGENT = /OhMyGame(?:['’]s (?:own )?agent| 内置的 agent| 的 agent)/g;
/** Messages about the name a coding agent is told, which really is upstream's. */
const UPSTREAM_KEY = /^identifyAsOhMyGame/;

/** A sentence written about upstream, as this fork shows it. */
export function branded(text: string): string {
  return text.replace(UPSTREAM_AGENT, AGENT_NAME).replace(/OhMyGame/g, (name, offset: number) =>
    UPSTREAM_SERVICE.test(text.slice(offset + name.length)) ? name : APP_NAME);
}

/** Every message of a locale, with its structure and keys kept. */
export function brandedMessages<T>(messages: T): T {
  if (typeof messages === "string") return branded(messages) as T;
  if (!messages || typeof messages !== "object") return messages;
  return Object.fromEntries(Object.entries(messages).map(([key, value]) =>
    [key, UPSTREAM_KEY.test(key) ? value : brandedMessages(value)])) as T;
}
