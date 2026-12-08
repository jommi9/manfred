/**
 * The small host behind a playtest link: it serves a shared game's files and keeps the notes
 * its players leave until the maker's app collects them. One file with no dependencies, so it
 * deploys as a Cloudflare Worker with an R2 bucket (`BUCKET`) and a secret (`ADMIN_KEY`);
 * `local.ts` runs the same code on this computer. See docs/playtest-links.md.
 *
 * Anyone with a link can play its game and leave notes on it, and nothing else. Everything
 * under `/admin/` needs the key. What a player sends is only bounded here, and kept as it came:
 * the app checks every note, as it does a note from its own preview, before it keeps one. So
 * the host never reads a note or a file into anything but storage, which keeps a request
 * within the few milliseconds of work a free Worker gets.
 */

/** The part of an R2 bucket the host uses. */
export interface HostBucket {
  get(key: string): Promise<{ body?: unknown; arrayBuffer(): Promise<ArrayBuffer>; size: number } | null>;
  put(key: string, value: ArrayBuffer | string | ReadableStream): Promise<unknown>;
  delete(keys: string | string[]): Promise<unknown>;
  list(options: { prefix: string; cursor?: string; limit?: number }): Promise<{ objects: { key: string; size: number; uploaded: Date }[]; truncated: boolean; cursor?: string }>;
}

export interface HostEnvironment {
  BUCKET: HostBucket;
  ADMIN_KEY?: string;
}

/** What the host keeps about a link. */
export interface HostLink {
  title: string;
  /** The uploaded build that the link serves. */
  build: string;
  createdAt: string;
  updatedAt: string;
  /** After this the link serves nothing and takes no notes. */
  expiresAt?: string;
  maxNotes: number;
}

export const HOST_NAME = "ohmygame-playtest";
export const HOST_VERSION = 1;
/** A note with its three pictures. The app's own limit is larger; a stranger's is not. */
export const MAX_NOTE_BYTES = 8 * 1024 * 1024;
export const MAX_FILE_BYTES = 100 * 1024 * 1024;
export const DEFAULT_MAX_NOTES = 200;
/** A link takes notes no faster than this, whoever sends them. */
const MIN_NOTE_INTERVAL_MS = 1_000;
const NOTES_PATH = "~notes";
const LINK_ID = /^[a-z0-9]{20,40}$/;
const BUILD_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
const NOTE_ID = /^[a-z0-9]{9,12}-[a-z0-9]{8}$/;

const TYPES: Record<string, string> = {
  html: "text/html; charset=utf-8", htm: "text/html; charset=utf-8", js: "text/javascript; charset=utf-8", mjs: "text/javascript; charset=utf-8",
  css: "text/css; charset=utf-8", json: "application/json; charset=utf-8", map: "application/json; charset=utf-8", txt: "text/plain; charset=utf-8",
  xml: "application/xml", svg: "image/svg+xml", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp",
  avif: "image/avif", ico: "image/x-icon", bmp: "image/bmp", ktx2: "image/ktx2", mp3: "audio/mpeg", ogg: "audio/ogg", oga: "audio/ogg", wav: "audio/wav",
  m4a: "audio/mp4", aac: "audio/aac", flac: "audio/flac", opus: "audio/ogg", mp4: "video/mp4", webm: "video/webm", ogv: "video/ogg",
  woff: "font/woff", woff2: "font/woff2", ttf: "font/ttf", otf: "font/otf", wasm: "application/wasm", glb: "model/gltf-binary",
  gltf: "model/gltf+json", webmanifest: "application/manifest+json", atlas: "text/plain; charset=utf-8", fnt: "text/plain; charset=utf-8",
};

// Nothing here is for search engines, and a game's own requests must not carry its link elsewhere.
const PRIVATE = { "x-robots-tag": "noindex, nofollow", "referrer-policy": "no-referrer", "x-content-type-options": "nosniff" };

const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...PRIVATE } });
const fail = (status: number, error: string) => json({ error }, status);
const page = (status: number, text: string) => new Response(
  `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Playtest</title><body style="margin:0;min-height:100vh;display:grid;place-items:center;background:#111;color:#eee;font:16px/1.4 system-ui,sans-serif"><p style="max-width:28em;padding:24px;text-align:center">${text}</p>`,
  { status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", ...PRIVATE } },
);

const metaKey = (id: string) => `links/${id}/meta.json`;
const filesPrefix = (id: string, build: string) => `links/${id}/b/${build}/`;
const notesPrefix = (id: string) => `links/${id}/notes/`;

/** A path inside a build, or nothing when it would leave it. */
function filePath(encoded: string): string | undefined {
  let decoded: string;
  try {
    decoded = decodeURIComponent(encoded);
  } catch {
    return undefined;
  }
  const parts = decoded.split("/");
  if (decoded.length > 1_000 || parts.some((part) => !part || part === "." || part === ".." || part.includes("\\") || part.includes("\0"))) return undefined;
  return parts.join("/");
}

async function readLink(bucket: HostBucket, id: string): Promise<HostLink | undefined> {
  const object = await bucket.get(metaKey(id));
  if (!object) return undefined;
  try {
    return JSON.parse(new TextDecoder().decode(await object.arrayBuffer())) as HostLink;
  } catch {
    return undefined;
  }
}

const ended = (link: HostLink, now: number) => !!link.expiresAt && Date.parse(link.expiresAt) <= now;

async function listAll(bucket: HostBucket, prefix: string, most = 5_000): Promise<{ key: string; size: number; uploaded: Date }[]> {
  const found: { key: string; size: number; uploaded: Date }[] = [];
  let cursor: string | undefined;
  do {
    const batch = await bucket.list({ prefix, cursor, limit: 1_000 });
    found.push(...batch.objects);
    cursor = batch.truncated ? batch.cursor : undefined;
  } while (cursor && found.length < most);
  return found;
}

async function removeAll(bucket: HostBucket, prefix: string): Promise<void> {
  for (;;) {
    const batch = await bucket.list({ prefix, limit: 1_000 });
    if (batch.objects.length) await bucket.delete(batch.objects.map((object) => object.key));
    if (!batch.truncated || !batch.objects.length) return;
  }
}

/** Reads a body of at most `most` bytes; nothing when it is longer than that. */
async function readBody(request: Request, most: number): Promise<ArrayBuffer | undefined> {
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > most) return undefined;
  const body = await request.arrayBuffer();
  return body.byteLength > most ? undefined : body;
}

/** The key is compared by its hash, so how long the comparison takes says nothing about it. */
async function isAdmin(request: Request, env: HostEnvironment): Promise<boolean> {
  const header = request.headers.get("authorization") ?? "";
  if (!env.ADMIN_KEY || env.ADMIN_KEY.length < 16 || !header.startsWith("Bearer ")) return false;
  const digest = async (text: string) => new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
  const [given, wanted] = await Promise.all([digest(header.slice(7)), digest(env.ADMIN_KEY)]);
  let difference = 0;
  for (let index = 0; index < wanted.length; index += 1) difference |= given[index] ^ wanted[index];
  return difference === 0;
}

async function serveGame(bucket: HostBucket, id: string, rest: string, url: URL): Promise<Response> {
  const link = await readLink(bucket, id);
  if (!link) return page(404, "This playtest link doesn't exist.");
  if (ended(link, Date.now())) return page(410, "This playtest has ended. Thank you for playing.");
  if (rest === "" && !url.pathname.endsWith("/")) return new Response(null, { status: 302, headers: { location: `${url.pathname}/${url.search}`, ...PRIVATE } });
  let path = rest === "" ? "index.html" : filePath(rest.endsWith("/") ? `${rest}index.html` : rest);
  if (!path) return page(404, "Not found.");
  let object = await bucket.get(filesPrefix(id, link.build) + path);
  if (!object && !/\.[a-z0-9]{1,12}$/i.test(path)) {
    path = `${path}/index.html`;
    object = await bucket.get(filesPrefix(id, link.build) + path);
  }
  if (!object) return page(404, "Not found.");
  const extension = /\.([a-z0-9]+)$/i.exec(path)?.[1]?.toLowerCase() ?? "";
  return new Response((object.body as BodyInit | undefined) ?? await object.arrayBuffer(), {
    headers: { "content-type": TYPES[extension] ?? "application/octet-stream", "cache-control": "no-cache", ...PRIVATE },
  });
}

async function takeNote(request: Request, bucket: HostBucket, id: string, url: URL): Promise<Response> {
  // The game posts to its own address: another site's page has no business leaving notes here.
  const origin = request.headers.get("origin");
  if (origin && origin !== url.origin) return fail(403, "Notes come from the game itself");
  if (!/^application\/json\b/i.test(request.headers.get("content-type") ?? "")) return fail(415, "Send the note as JSON");
  const link = await readLink(bucket, id);
  if (!link) return fail(404, "This playtest link doesn't exist");
  const now = Date.now();
  if (ended(link, now)) return fail(410, "This playtest has ended");
  const body = await readBody(request, MAX_NOTE_BYTES);
  if (!body) return fail(413, "The note is too large");
  // An object, by its first and last byte: the app is what reads it.
  const bytes = new Uint8Array(body);
  if (bytes.length < 2 || bytes[0] !== 0x7b || bytes[bytes.length - 1] !== 0x7d) return fail(400, "The note can't be read");
  const waiting = await bucket.list({ prefix: notesPrefix(id), limit: 1_000 });
  if (waiting.objects.length >= Math.min(1_000, link.maxNotes)) return fail(429, "This link has all the notes it can hold for now");
  if (waiting.objects.some((object) => now - object.uploaded.getTime() < MIN_NOTE_INTERVAL_MS)) return fail(429, "Notes are coming too fast");
  const random = [...crypto.getRandomValues(new Uint8Array(4))].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  const noteId = `${now.toString(36).padStart(9, "0")}-${random}`;
  // The id starts with when the note came, which is how the app knows.
  await bucket.put(`${notesPrefix(id)}${noteId}.json`, body);
  return json({ ok: true }, 201);
}

async function admin(request: Request, bucket: HostBucket, parts: string[], url: URL): Promise<Response> {
  const method = request.method;
  if (parts[0] === "ping" && parts.length === 1 && method === "GET") return json({ ok: true, host: HOST_NAME, version: HOST_VERSION });
  if (parts[0] !== "links" || !LINK_ID.test(parts[1] ?? "")) return fail(404, "Not found");
  const id = parts[1];

  if (parts.length === 2) {
    if (method === "GET") {
      const link = await readLink(bucket, id);
      if (!link) return fail(404, "No such link");
      return json({ link, notes: (await bucket.list({ prefix: notesPrefix(id), limit: 1_000 })).objects.length, url: `${url.origin}/p/${id}/` });
    }
    if (method === "DELETE") {
      await removeAll(bucket, `links/${id}/`);
      return json({ ok: true });
    }
    if (method === "PUT") {
      const body = await readBody(request, 16 * 1024);
      let wanted: Partial<HostLink>;
      try {
        wanted = JSON.parse(new TextDecoder().decode(body)) as Partial<HostLink>;
      } catch {
        return fail(400, "The link's details can't be read");
      }
      if (!wanted || typeof wanted.build !== "string" || !BUILD_ID.test(wanted.build)) return fail(400, "The link needs the build it serves");
      if (!(await bucket.get(`${filesPrefix(id, wanted.build)}index.html`))) return fail(409, "That build has no index.html");
      if (wanted.expiresAt !== undefined && Number.isNaN(Date.parse(String(wanted.expiresAt)))) return fail(400, "The link's end isn't a date");
      const before = await readLink(bucket, id);
      const now = new Date().toISOString();
      const maxNotes = typeof wanted.maxNotes === "number" && Number.isInteger(wanted.maxNotes) && wanted.maxNotes > 0 ? Math.min(1_000, wanted.maxNotes) : DEFAULT_MAX_NOTES;
      const link: HostLink = {
        title: typeof wanted.title === "string" ? wanted.title.slice(0, 200) : "",
        build: wanted.build,
        createdAt: before?.createdAt ?? now,
        updatedAt: now,
        ...(wanted.expiresAt !== undefined ? { expiresAt: new Date(String(wanted.expiresAt)).toISOString() } : {}),
        maxNotes,
      };
      await bucket.put(metaKey(id), JSON.stringify(link));
      // The link serves one build: the files of the ones before it go once it has changed over.
      const stale = (await listAll(bucket, `links/${id}/b/`)).filter((object) => !object.key.startsWith(filesPrefix(id, link.build)));
      for (let index = 0; index < stale.length; index += 1_000) await bucket.delete(stale.slice(index, index + 1_000).map((object) => object.key));
      return json({ link, url: `${url.origin}/p/${id}/` });
    }
    return fail(405, "Method not allowed");
  }

  if (parts[2] === "builds" && BUILD_ID.test(parts[3] ?? "") && parts[4] === "files" && parts.length > 5 && method === "PUT") {
    const path = filePath(parts.slice(5).join("/"));
    if (!path) return fail(400, "The file's path can't be used");
    // A file goes to storage as it arrives; the length it declares is what bounds it.
    const declared = request.headers.get("content-length");
    if (declared !== null && !(Number(declared) <= MAX_FILE_BYTES)) return fail(413, "The file is too large");
    const value = declared !== null && Number(declared) > 0 && request.body ? request.body : await readBody(request, MAX_FILE_BYTES);
    if (!value) return fail(413, "The file is too large");
    await bucket.put(filesPrefix(id, parts[3]) + path, value);
    return json({ ok: true });
  }

  if (parts[2] === "notes" && parts.length === 3 && method === "GET") {
    const notes = (await listAll(bucket, notesPrefix(id), 1_000)).map((object) => ({ id: object.key.slice(notesPrefix(id).length, -".json".length), size: object.size }));
    return json({ notes: notes.filter((note) => NOTE_ID.test(note.id)).sort((a, b) => a.id.localeCompare(b.id)) });
  }
  if (parts[2] === "notes" && parts.length === 4 && NOTE_ID.test(parts[3])) {
    const key = `${notesPrefix(id)}${parts[3]}.json`;
    if (method === "GET") {
      const object = await bucket.get(key);
      if (!object) return fail(404, "No such note");
      return new Response(await object.arrayBuffer(), { headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...PRIVATE } });
    }
    if (method === "DELETE") {
      await bucket.delete(key);
      return json({ ok: true });
    }
  }
  return fail(404, "Not found");
}

export async function handle(request: Request, env: HostEnvironment): Promise<Response> {
  const url = new URL(request.url);
  const parts = url.pathname.split("/").filter((part, index) => index > 0);
  if (parts[0] === "admin") {
    if (!(await isAdmin(request, env))) return fail(401, "The key is missing or wrong");
    return admin(request, env.BUCKET, parts.slice(1).filter(Boolean), url);
  }
  if (parts[0] === "p" && LINK_ID.test(parts[1] ?? "")) {
    const rest = parts.slice(2).join("/");
    if (rest === NOTES_PATH) return request.method === "POST" ? takeNote(request, env.BUCKET, parts[1], url) : fail(405, "Method not allowed");
    if (request.method !== "GET" && request.method !== "HEAD") return fail(405, "Method not allowed");
    return serveGame(env.BUCKET, parts[1], rest, url);
  }
  return page(404, "Nothing here.");
}

export default {
  async fetch(request: Request, env: HostEnvironment): Promise<Response> {
    try {
      return await handle(request, env);
    } catch {
      return fail(500, "The playtest host had a problem");
    }
  },
};
