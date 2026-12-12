import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { PlaytestHostSettings, PlaytestLinkError, PlaytestLinks, playtestHostUrl, withPlaytestScript } from "../src/daemon/playtest-link.js";
import { MAX_PLAYTEST_NOTES, PlaytestNotes } from "../src/daemon/playtest-notes.js";
import { handle, MAX_NOTE_BYTES, type HostBucket } from "../src/playtest-host/worker.js";

const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const KEY = "a-key-of-enough-length";
const HOST = "https://playtest.example";
const folders: string[] = [];
afterEach(async () => {
  for (const folder of folders.splice(0)) await rm(folder, { recursive: true, force: true });
});

async function folder(prefix: string) {
  const created = await mkdtemp(path.join(tmpdir(), prefix));
  folders.push(created);
  return created;
}

/** A bucket in memory; `later` makes what it holds older, as the host's pace limit sees it. */
function memoryBucket() {
  const objects = new Map<string, { data: Uint8Array; uploaded: Date }>();
  const later = (milliseconds: number) => { for (const object of objects.values()) object.uploaded = new Date(object.uploaded.getTime() - milliseconds); };
  const bucket: HostBucket = {
    async get(key) {
      const object = objects.get(key);
      return object ? { size: object.data.byteLength, arrayBuffer: async () => object.data.slice().buffer as ArrayBuffer } : null;
    },
    async put(key, value) {
      objects.set(key, { data: typeof value === "string" ? new TextEncoder().encode(value) : new Uint8Array(value instanceof ArrayBuffer ? value : await new Response(value).arrayBuffer()), uploaded: new Date() });
    },
    async delete(keys) {
      for (const key of Array.isArray(keys) ? keys : [keys]) objects.delete(key);
    },
    async list({ prefix, limit = 1_000 }) {
      const found = [...objects].filter(([key]) => key.startsWith(prefix)).sort(([a], [b]) => a.localeCompare(b)).map(([key, object]) => ({ key, size: object.data.byteLength, uploaded: object.uploaded }));
      return { objects: found.slice(0, limit), truncated: found.length > limit };
    },
  };
  return { bucket, objects, later };
}

function host() {
  const memory = memoryBucket();
  const call = (input: string | URL | Request, init?: RequestInit) => handle(new Request(input, init), { BUCKET: memory.bucket, ADMIN_KEY: KEY });
  return { ...memory, call, fetcher: call as typeof fetch };
}

const note = (fields: Record<string, unknown> = {}) => ({
  frame: { image: PNG, width: 1, height: 1 },
  note: { text: "The second gap is too wide", shapes: [], inputs: [{ t: -0.5, type: "pointerdown", button: 0, x: 0.5, y: 0.5 }], viewport: { width: 390, height: 844 }, pageTime: 42, state: { level: 2 } },
  path: "/",
  from: { name: "  Maija\nK  ", build: "20261207-153000" },
  diagnostics: [{ kind: "runtime", message: "boom" }, { kind: "nonsense" }],
  ...fields,
});

async function game() {
  const built = await folder("playtest-link-build-");
  await mkdir(path.join(built, "assets"));
  await writeFile(path.join(built, "index.html"), "<!doctype html><html><head><title>Game</title></head><body><canvas></canvas></body></html>");
  await writeFile(path.join(built, "assets", "hero sprite.png"), Buffer.from(PNG.split(",")[1], "base64"));
  return built;
}

async function setup() {
  const remote = host();
  const settings = new PlaytestHostSettings(await folder("playtest-link-data-"), remote.fetcher);
  await settings.update({ url: `${HOST}/`, key: KEY });
  const project = { id: "project", name: "Gap Runner", workspacePath: await folder("playtest-link-project-") };
  return { remote, settings, project, links: new PlaytestLinks(settings, remote.fetcher), notes: new PlaytestNotes() };
}

const post = (remote: ReturnType<typeof host>, url: string, body: unknown, headers: Record<string, string> = {}) =>
  remote.call(`${url}~notes`, { method: "POST", headers: { "content-type": "application/json", origin: HOST, ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) });

describe("the playtest host", () => {
  it("does nothing for the app without the key", async () => {
    const remote = host();
    expect((await remote.call(`${HOST}/admin/ping`)).status).toBe(401);
    expect((await remote.call(`${HOST}/admin/ping`, { headers: { authorization: "Bearer a-key-of-enough-lengtH" } })).status).toBe(401);
    expect(await (await remote.call(`${HOST}/admin/ping`, { headers: { authorization: `Bearer ${KEY}` } })).json()).toMatchObject({ host: "ohmygame-playtest" });
    expect((await remote.call(`${HOST}/`)).status).toBe(404);
  });

  it("takes an address that is https, or this computer", () => {
    expect(playtestHostUrl(" https://playtest.example/anything?x=1 ")).toBe("https://playtest.example");
    expect(playtestHostUrl("http://localhost:43190")).toBe("http://localhost:43190");
    expect(() => playtestHostUrl("http://playtest.example")).toThrow(PlaytestLinkError);
    expect(() => playtestHostUrl("https://me:secret@playtest.example")).toThrow(PlaytestLinkError);
    expect(() => playtestHostUrl("playtest")).toThrow(PlaytestLinkError);
  });
});

describe("a playtest link", () => {
  it("puts the note card's script first in a page", () => {
    expect(withPlaytestScript("<html><head lang='en'><script src=game.js></script></head></html>", "abc")).toBe("<html><head lang='en'><script src=\"/p/abc/__ohmygame_playtest__.js\"></script><script src=game.js></script></head></html>");
    expect(withPlaytestScript("<canvas></canvas>", "abc")).toBe("<script src=\"/p/abc/__ohmygame_playtest__.js\"></script><canvas></canvas>");
  });

  it("serves the game with the note card in it, and nothing to anyone without the link", async () => {
    const { remote, project, links, settings } = await setup();
    expect(settings.get()).toEqual({ configured: true, url: HOST });
    const link = await links.share(project, await game(), new Date(2026, 11, 7, 15, 30, 0));
    expect(link).toMatchObject({ build: "20261207-153000", received: 0 });
    expect(link.url).toMatch(/^https:\/\/playtest\.example\/p\/[a-f0-9]{32}\/$/);
    expect(await links.get(project)).toEqual(link);
    // The key stays out of the project, which an agent reads.
    expect(await readFile(path.join(project.workspacePath, ".ohmygame/local/playtest-link.json"), "utf8")).not.toContain(KEY);

    const page = await remote.call(link.url);
    expect(page.headers.get("content-type")).toContain("text/html");
    expect(page.headers.get("referrer-policy")).toBe("no-referrer");
    expect(page.headers.get("x-robots-tag")).toContain("noindex");
    const html = await page.text();
    const script = /<head><script src="(\/p\/[a-f0-9]{32}\/__ohmygame_playtest__\.js)"><\/script><title>/.exec(html)?.[1];
    expect(script).toBeTruthy();
    const bridge = await (await remote.call(`${HOST}${script}`)).text();
    const inside = new URL(link.url).pathname;
    expect(bridge).toContain(`const friend = {"notes":"${inside}~notes","root":"${inside}","build":"20261207-153000"};`);
    expect((await remote.call(`${link.url}assets/hero%20sprite.png`)).headers.get("content-type")).toBe("image/png");
    expect((await remote.call(link.url.slice(0, -1))).status).toBe(302);
    expect((await remote.call(`${link.url}assets/missing.png`)).status).toBe(404);
    expect((await remote.call(`${link.url}..%2F..%2Fmeta.json`)).status).toBe(404);
    expect((await remote.call(`${HOST}/p/${"0".repeat(32)}/`)).status).toBe(404);
  });

  it("keeps the same link when the game is uploaded again, and drops the upload before", async () => {
    const { remote, project, links } = await setup();
    const built = await game();
    const first = await links.share(project, built, new Date(2026, 11, 7, 15, 30, 0));
    await writeFile(path.join(built, "index.html"), "<head></head>second");
    await rm(path.join(built, "assets"), { recursive: true });
    const second = await links.share(project, built, new Date(2026, 11, 7, 16, 0, 0));
    expect(second.url).toBe(first.url);
    expect(second).toMatchObject({ createdAt: first.createdAt, build: "20261207-160000" });
    expect(await (await remote.call(second.url)).text()).toContain("second");
    expect((await remote.call(`${second.url}assets/hero%20sprite.png`)).status).toBe(404);
    expect([...remote.objects.keys()].some((key) => key.includes("/b/20261207-153000/"))).toBe(false);
  });

  it("sends along what was chosen: tuning, panels and a question, and keeps the choice", async () => {
    const { remote, settings, project } = await setup();
    const tuning = [{ id: "speed", label: "Speed", value: 2, min: 0, max: 5 }];
    const panel = (id: string, title: string) => ({ id, title, entry: "index.html", updatedAt: "2026-12-12T00:00:00.000Z" });
    const html: Record<string, string> = {
      boost: "<html><head></head><body><button onclick=\"manfredPanel.sendToGame({boost:1})\">Boost</button></body></html>",
      hud: "<html><head></head><body>Hitboxes</body></html>",
    };
    const links = new PlaytestLinks(settings, remote.fetcher, {
      tuning: async () => tuning,
      panels: {
        list: async () => [panel("boost", "Boost"), panel("hud", "Hitbox viewer")],
        readHtml: async (_project, id) => html[id] ? { panel: panel(id, id === "hud" ? "Hitbox viewer" : "Boost"), html: html[id] } : undefined,
      },
    });
    // A first share starts with tuning on, since the game has values to tune.
    expect(await links.state(project)).toEqual({
      options: { notes: true, tuning: true, panels: [] },
      shareable: { tuning: 1, panels: [{ id: "boost", title: "Boost", changesGame: true }, { id: "hud", title: "Hitbox viewer", changesGame: false }] },
    });
    const link = await links.share(project, await game(), new Date(2026, 11, 7, 15, 30, 0), { notes: false, tuning: true, panels: ["hud"], question: "  Is the\nsecond gap  too wide? " });
    expect(link.options).toEqual({ notes: false, tuning: true, panels: ["hud"], question: "Is the second gap too wide?" });
    const bridge = await (await remote.call(`${link.url}__ohmygame_playtest__.js`)).text();
    expect(bridge).toContain(`"feedback":false,"question":"Is the second gap too wide?","tuning":${JSON.stringify(tuning)},"panels":[{"id":"hud","title":"Hitbox viewer"}]`);
    expect(await (await remote.call(`${link.url}__ohmygame_playtest__/panels/hud.html`)).text()).toContain("Hitboxes");
    expect((await remote.call(`${link.url}__ohmygame_playtest__/panels/boost.html`)).status).toBe(404);
    // Uploading again keeps the choice.
    expect((await links.share(project, await game())).options).toEqual(link.options);
    await expect(links.share(project, await game(), undefined, { notes: true, tuning: false, panels: ["gone"] })).rejects.toThrow('"gone" is gone');
  });

  it("brings back the values a friend tuned and the question they answered", async () => {
    const { remote, project, links, notes } = await setup();
    const link = await links.share(project, await game());
    await post(remote, link.url, note({ tuning: { speed: 3.5, fog: false, "bad id": 1, worse: "x" }, from: { name: "Maija", question: "Too hard?\u2028" } }));
    await links.pull(project, notes);
    const [kept] = await notes.list(project);
    expect(kept.tuning).toEqual({ speed: 3.5, fog: false });
    expect(kept.from).toEqual({ name: "Maija", question: "Too hard?" });
  });

  it("refuses a build without a page to open", async () => {
    const { project, links } = await setup();
    await expect(links.share(project, await folder("playtest-link-empty-"))).rejects.toThrow("index.html");
    expect(await links.get(project)).toBeUndefined();
  });

  it("brings a friend's note into the project's notes, once, as someone else's", async () => {
    const { remote, project, links, notes } = await setup();
    const link = await links.share(project, await game(), new Date(2026, 11, 7, 15, 30, 0));
    const inside = new URL(link.url).pathname;
    expect((await post(remote, link.url, note({ path: `${inside}levels/2?seed=7`, diagnostics: [{ kind: "runtime", message: `boom at ${link.url}game.js:3` }, { kind: "nonsense" }] }))).status).toBe(201);
    // The host holds what was sent as it came; the app is what checks it.
    remote.later(5_000);
    expect((await post(remote, link.url, { frame: { image: "data:text/html;base64,AAAA", width: 1, height: 1 }, note: { text: "junk" } })).status).toBe(201);

    const pulled = await links.pull(project, notes, new Date(2026, 11, 7, 17, 0, 0));
    expect(pulled).toMatchObject({ imported: 1, waiting: 0, link: { received: 1 } });
    const [kept] = await notes.list(project);
    expect(kept).toMatchObject({
      status: "open",
      text: "The second gap is too wide",
      from: { name: "Maija K", build: "20261207-153000" },
      state: { level: 2 },
      viewport: { width: 390, height: 844 },
      // Where in the game, without the link's own address, which is the way in to it.
      path: "/levels/2?seed=7",
      diagnostics: [{ kind: "runtime", message: "boom at /game.js:3" }],
    });
    expect(JSON.stringify(kept)).not.toContain(inside.split("/")[2]);
    expect(kept.diagnostics).toHaveLength(1);
    expect((await notes.image(project, kept.id, kept.images.frame))?.mediaType).toBe("image/png");
    // Both left the host: the one that was kept and the one nobody could read.
    expect([...remote.objects.keys()].filter((key) => key.includes("/notes/"))).toEqual([]);
    expect(await links.pull(project, notes)).toMatchObject({ imported: 0, waiting: 0 });
    expect(await notes.list(project)).toHaveLength(1);
  });

  it("leaves notes on the host while the project has no room for them", async () => {
    const { remote, project, links, notes } = await setup();
    const link = await links.share(project, await game());
    await post(remote, link.url, note());
    const directory = path.join(project.workspacePath, ".ohmygame/local/notes");
    for (let index = 0; index < MAX_PLAYTEST_NOTES; index += 1) await mkdir(path.join(directory, `20260101-000000-${String(index).padStart(4, "0")}`), { recursive: true });
    expect(await links.pull(project, notes)).toMatchObject({ imported: 0, waiting: 1 });
    await rm(directory, { recursive: true });
    expect(await links.pull(project, notes)).toMatchObject({ imported: 1, waiting: 0 });
  });

  it("takes notes only from the game itself, of a size and at a pace a person writes", async () => {
    const { remote, project, links } = await setup();
    const link = await links.share(project, await game());
    expect((await post(remote, link.url, note(), { origin: "https://elsewhere.example" })).status).toBe(403);
    expect((await post(remote, link.url, note(), { "content-type": "text/plain" })).status).toBe(415);
    expect((await post(remote, link.url, "{")).status).toBe(400);
    expect((await post(remote, link.url, note({ padding: "x".repeat(MAX_NOTE_BYTES) }))).status).toBe(413);
    expect((await post(remote, `${HOST}/p/${"0".repeat(32)}/`, note())).status).toBe(404);
    expect((await post(remote, link.url, note())).status).toBe(201);
    expect((await post(remote, link.url, note())).status).toBe(429);
    remote.later(5_000);
    expect((await post(remote, link.url, note())).status).toBe(201);
    expect((await remote.call(`${link.url}~notes`)).status).toBe(405);
    // Reading the notes back takes the key.
    const id = new URL(link.url).pathname.split("/")[2];
    expect((await remote.call(`${HOST}/admin/links/${id}/notes`)).status).toBe(401);
  });

  it("stops serving and taking notes when it has ended", async () => {
    const { remote, project, links, notes } = await setup();
    const link = await links.share(project, await game());
    await post(remote, link.url, note());
    await links.end(project);
    expect(await links.get(project)).toBeUndefined();
    expect((await remote.call(link.url)).status).toBe(404);
    expect((await post(remote, link.url, note())).status).toBe(404);
    expect(remote.objects.size).toBe(0);
    await expect(links.pull(project, notes)).rejects.toThrow("no playtest link");
  });

  it("says when the host is not set up, or is another one than the link's", async () => {
    const { remote, project, links, settings, notes } = await setup();
    await links.share(project, await game());
    await expect(settings.update({ url: HOST, key: "short" })).rejects.toThrow("at least 16");
    await expect(settings.update({ url: HOST, key: "another-key-of-enough-length" })).rejects.toThrow("refused the key");
    const other = new PlaytestHostSettings(await folder("playtest-link-data-"), (async (input: string | URL | Request, init?: RequestInit) => remote.call(String(input).replace("https://other.example", HOST), init)) as typeof fetch);
    await other.update({ url: "https://other.example", key: KEY });
    await expect(new PlaytestLinks(other, remote.fetcher).pull(project, notes)).rejects.toThrow("no longer set up");
    await settings.clear();
    expect(settings.get()).toEqual({ configured: false });
    await expect(links.share(project, await game())).rejects.toThrow("Set up a playtest host first");
  });
});
