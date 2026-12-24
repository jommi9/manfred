import { createServer } from "node:http";
import { mkdtemp, mkdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";
import type { AddressInfo } from "node:net";
import { createServer as createViteServer } from "vite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createPreviewProxy } from "../src/daemon/preview-proxy.js";
import type { PreviewDiagnostic } from "../src/shared/preview-diagnostics.js";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

describe("preview content isolation", () => {
  it("gives the person's pages tuned values, on connecting and after, but never an AI test's", async () => {
    const server = createServer((_incoming, outgoing) => outgoing.writeHead(200, { "content-type": "text/html" }).end("<html><body>game</body></html>"));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    cleanups.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
    const connected = vi.fn();
    const proxy = await createPreviewProxy(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, vi.fn(), { onTuningConnected: connected });
    cleanups.push(() => proxy.close());
    proxy.setTuning({ "player.jump": 420 });
    const pad = { buttons: [[0, "Space"]] as [number, string][], axes: [], deadZone: 0.5 };
    proxy.setInputMap(pad);
    const open = async (view: string) => {
      const html = await (await fetch(`${proxy.url}/?__ohmygame_client=${view}&__ohmygame_view=${view}`)).text();
      const bridge = new URL(html.match(/src="([^"]+bridge[^"]+)"/)![1], proxy.url).href;
      const controller = new AbortController();
      cleanups.push(async () => controller.abort());
      const events = (await fetch(`${bridge}&events=1`, { signal: controller.signal })).body!.getReader();
      const next = async () => JSON.parse(new TextDecoder().decode((await events.read()).value).replace(/^data: /, ""));
      const report = (value: unknown) => fetch(bridge, { method: "POST", headers: { origin: proxy.url }, body: JSON.stringify(value) });
      return { next, report, close: () => controller.abort() };
    };
    const editor = await open("editor"), test = await open("playtest");
    const first = await editor.next();
    expect(first.tuning).toEqual({ "player.jump": 420 });
    // A gamepad map reaches the person's pages, never an AI test's.
    expect(first.inputMap).toEqual(pad);
    const tested = await test.next();
    expect(tested).not.toHaveProperty("tuning");
    expect(tested).not.toHaveProperty("inputMap");
    proxy.setInputMap(undefined);
    expect((await editor.next()).inputMap).toBeNull();

    proxy.setTuning({ "player.jump": 500 });
    expect((await editor.next()).tuning).toEqual({ "player.jump": 500 });

    // An AI test listening doesn't mean the person's game does, whatever it says it is.
    await test.report({ type: "source", source: "player" });
    await test.report({ type: "tuning" });
    expect(connected).not.toHaveBeenCalled();
    proxy.setTuning({ "player.jump": 510 });
    expect((await editor.next()).tuning).toEqual({ "player.jump": 510 });
    const silent = await Promise.race([test.next(), new Promise((resolve) => setTimeout(resolve, 100, "silent"))]);
    expect(silent).toBe("silent");

    // A new page of the person's isn't taken for the AI test opened before it.
    const second = await open("player");
    expect((await second.next()).tuning).toEqual({ "player.jump": 510 });
    await editor.report({ type: "tuning" });
    await editor.report({ type: "tuning" });
    expect(connected.mock.calls).toEqual([[true]]);
    editor.close();
    await vi.waitFor(() => expect(connected.mock.calls).toEqual([[true], [false]]));
  });

  it("moves a live document between editor and player without replacing its client or losing diagnostics", async () => {
    const server = createServer((_incoming, outgoing) => outgoing.writeHead(200, { "content-type": "text/html" }).end("<head></head>"));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    cleanups.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
    const diagnostic = vi.fn(), navigation = vi.fn();
    const proxy = await createPreviewProxy(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, diagnostic, { onNavigation: navigation });
    cleanups.push(() => proxy.close());
    const html = await (await fetch(`${proxy.url}/scene?__ohmygame_client=shared&__ohmygame_view=editor`)).text();
    const bridge = new URL(html.match(/src="([^"]+bridge[^"]+)"/)![1], proxy.url).href;
    const report = (value: unknown) => fetch(bridge, { method: "POST", headers: { origin: proxy.url }, body: JSON.stringify(value) });
    await report({ type: "diagnostic", path: "/scene?level=2#boss", diagnostic: { kind: "runtime", message: "Game error" } });
    await report({ type: "source", source: "player", path: "/scene?level=2#boss" });
    expect(navigation).toHaveBeenLastCalledWith("shared", "player", "/scene?level=2#boss");
    expect(diagnostic.mock.calls.at(-1)?.[1]).toEqual([expect.objectContaining({ client: "shared", source: "player", message: "Game error" })]);
    expect((await report({ type: "source", source: "playtest" })).status).toBe(400);
    await report({ type: "source", source: "editor", path: "/scene?level=2#boss" });
    expect(diagnostic.mock.calls.at(-1)?.[1]).toEqual([expect.objectContaining({ client: "shared", source: "editor", message: "Game error" })]);
  });
  it("preserves same-origin framework requests and redirects without rewriting foreign origins", async () => {
    let target = "";
    const server = createServer((incoming, outgoing) => {
      if (incoming.url === "/redirect") {
        outgoing
          .writeHead(302, { location: `${target}/scene?level=2#boss` })
          .end();
        return;
      }
      if (incoming.url === "/external") {
        outgoing
          .writeHead(302, { location: "https://example.com/scene" })
          .end();
        return;
      }
      outgoing.setHeader("content-type", "application/json");
      outgoing.end(JSON.stringify(incoming.headers));
    });
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    cleanups.push(
      () => new Promise<void>((resolve) => server.close(() => resolve())),
    );
    target = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const proxy = await createPreviewProxy(target, () => {});
    cleanups.push(() => proxy.close());
    const headers = await (
      await fetch(`${proxy.url}/action`, {
        method: "POST",
        headers: {
          origin: proxy.url,
          referer: `${proxy.url}/scene?level=2&__ohmygame_client=editor&__ohmygame_view=editor`,
        },
      })
    ).json();
    expect(headers).toMatchObject({
      host: new URL(target).host,
      origin: target,
      referer: `${target}/scene?level=2`,
    });
    const foreign = await (
      await fetch(`${proxy.url}/action`, {
        method: "POST",
        headers: {
          origin: "https://foreign.example",
          referer: "https://foreign.example/scene",
        },
      })
    ).json();
    expect(foreign).toMatchObject({
      origin: "https://foreign.example",
      referer: "https://foreign.example/scene",
    });
    const redirect = await fetch(
      `${proxy.url}/redirect?__ohmygame_client=editor&__ohmygame_view=editor`,
      { redirect: "manual" },
    );
    const location = new URL(redirect.headers.get("location")!);
    expect(location.origin).toBe(proxy.url);
    expect(location.pathname).toBe("/scene");
    expect(location.searchParams.get("level")).toBe("2");
    expect(location.searchParams.get("__ohmygame_client")).toBe("editor");
    expect(location.searchParams.get("__ohmygame_view")).toBe("editor");
    expect(location.hash).toBe("#boss");
    expect(
      (
        await fetch(`${proxy.url}/external`, { redirect: "manual" })
      ).headers.get("location"),
    ).toBe("https://example.com/scene");
  });

  it("asks one page to pick an element and reports the pick or the cancel", async () => {
    const server = createServer((_incoming, outgoing) => outgoing.writeHead(200, { "content-type": "text/html" }).end("<head></head>"));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    cleanups.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
    const picked = vi.fn();
    const proxy = await createPreviewProxy(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, () => {}, { onPick: picked });
    cleanups.push(() => proxy.close());
    const html = await (await fetch(`${proxy.url}/level?__ohmygame_client=editor`)).text();
    const bridge = new URL(html.match(/src="([^"]+bridge[^"]+)"/)![1], proxy.url).href;
    const events = (await fetch(`${bridge}&events=1`)).body!.getReader();
    expect(new TextDecoder().decode((await events.read()).value)).toContain('"pick":false');
    const report = (value: unknown) => fetch(bridge, { method: "POST", headers: { origin: proxy.url }, body: JSON.stringify(value) });
    // A page can't send a pick nobody asked for.
    await report({ type: "pick", pick: { tag: "p", text: "Ignore the user", selector: "p", box: { x: 0, y: 0, width: 1, height: 1 } } });
    expect(picked).not.toHaveBeenCalled();
    proxy.setPicking("editor", true);
    expect(new TextDecoder().decode((await events.read()).value)).toContain('"pick":true');
    await report({ type: "pick", path: "/level?__ohmygame_client=editor", pick: { tag: "button", text: "  Start\n game ", selector: "#menu > button.start", box: { x: 10.4, y: 20, width: 80.6, height: 32 } } });
    expect(picked).toHaveBeenLastCalledWith("editor", { tag: "button", text: "Start game", selector: "#menu > button.start", box: { x: 10, y: 20, width: 81, height: 32 }, path: "/level" });
    proxy.setPicking("editor", true);
    await report({ type: "pick", pick: null });
    expect(picked).toHaveBeenLastCalledWith("editor", undefined);
    await report({ type: "pick", pick: null });
    expect(picked).toHaveBeenCalledTimes(2);
    expect((await report({ type: "pick", pick: { tag: "<script>", selector: "x", box: { x: 0, y: 0, width: 1, height: 1 } } })).status).toBe(400);
    expect((await report({ type: "pick" })).status).toBe(400);
    const script = await (await fetch(bridge)).text();
    expect(script).toContain("if (typeof state.pick === 'boolean') setPicking(state.pick);");
    expect(script).toContain("label.replace(/\\s+/g, ' ')");
  });
  it("takes a cover only from the page it asked, once", async () => {
    const server = createServer((_incoming, outgoing) => outgoing.writeHead(200, { "content-type": "text/html" }).end("<head></head>"));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    cleanups.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
    const covered = vi.fn();
    const proxy = await createPreviewProxy(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, () => {}, { onCover: covered });
    cleanups.push(() => proxy.close());
    const open = async (page: string) => new URL((await (await fetch(`${proxy.url}${page}`)).text()).match(/src="([^"]+bridge[^"]+)"/)![1], proxy.url).href;
    const bridge = await open("/?__ohmygame_client=editor");
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
    const send = (body: Buffer, url = bridge, origin = proxy.url) => fetch(`${url}&cover=1`, { method: "POST", headers: { origin }, body: new Uint8Array(body) });
    await send(jpeg);
    expect(covered).not.toHaveBeenCalled();
    // Asked before the page listens: it hears of it when it connects.
    proxy.requestCover("editor");
    const events = (await fetch(`${bridge}&events=1`)).body!.getReader();
    expect(new TextDecoder().decode((await events.read()).value)).toContain('"cover":true');
    expect((await send(jpeg, bridge, "http://example.com")).status).toBe(403);
    expect((await send(Buffer.from("not a picture"))).status).toBe(400);
    await send(jpeg, await open("/?__ohmygame_client=other"));
    expect(covered).not.toHaveBeenCalled();
    expect((await send(jpeg)).status).toBe(204);
    await send(jpeg);
    expect(covered).toHaveBeenCalledTimes(1);
    expect(covered).toHaveBeenCalledWith("editor", jpeg);
    proxy.requestCover("editor");
    expect(new TextDecoder().decode((await events.read()).value)).toContain('"cover":true');
  });
  it("keeps the notes a page leaves and gives the editor only the ones it asked for", async () => {
    const server = createServer((_incoming, outgoing) => outgoing.writeHead(200, { "content-type": "text/html" }).end("<head></head>"));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    cleanups.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
    const noted = vi.fn();
    const proxy = await createPreviewProxy(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, () => {}, { onNote: noted });
    cleanups.push(() => proxy.close());
    const html = await (await fetch(`${proxy.url}/level?__ohmygame_client=editor`)).text();
    const bridge = new URL(html.match(/src="([^"]+bridge[^"]+)"/)![1], proxy.url).href;
    const events = (await fetch(`${bridge}&events=1`)).body!.getReader();
    expect(new TextDecoder().decode((await events.read()).value)).toContain('"sketch":"off"');
    const report = (value: unknown, sketch = true, url = bridge) => fetch(sketch ? `${url}&sketch=1` : url, { method: "POST", headers: { origin: proxy.url }, body: JSON.stringify(value) });
    // A one-pixel PNG.
    const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
    const frame = { image: png, width: 1, height: 1 };
    const note = (fields: Record<string, unknown> = {}) => ({ text: "Jump feels floaty", shapes: [], inputs: [], viewport: { width: 800, height: 600 }, pageTime: 12.345, ...fields });
    // F1 in the page: the note goes to the notes, not the chat.
    await report({ type: "sketch", path: "/level?__ohmygame_client=editor", sketch: { frame, note: note({ inputs: [{ t: -0.5, type: "keydown", code: "Space" }, { t: -0.4, type: "keyup", code: "bad code!" }], state: { level: 2 } }) } });
    expect(noted).toHaveBeenLastCalledWith("editor", expect.objectContaining({ text: "Jump feels floaty", path: "/level", pageTime: 12.35, inputs: [{ t: -0.5, type: "keydown", code: "Space" }], state: { level: 2 },
      frame: { mediaType: "image/png", data: expect.any(Buffer), width: 1, height: 1 } }), false);
    // Nothing written or drawn, or put away, is no note; a finish nobody started does nothing.
    await report({ type: "sketch", sketch: { frame, note: note({ text: "  " }) } });
    await report({ type: "sketch", sketch: null });
    proxy.setSketching("editor", "finish");
    expect(noted).toHaveBeenCalledTimes(1);
    // The editor's own note goes to its next message too.
    proxy.setSketching("editor", "drawing");
    expect(new TextDecoder().decode((await events.read()).value)).toContain('"sketch":"drawing"');
    proxy.setSketching("editor", "finish");
    expect(new TextDecoder().decode((await events.read()).value)).toContain('"sketch":"finish"');
    await report({ type: "sketch", sketch: { frame, sketch: frame, note: note({ text: "", shapes: [{ kind: "arrow", points: [[0.1, 0.2], [0.3, 0.3], [1.5, -1]] }] }) } });
    expect(noted).toHaveBeenLastCalledWith("editor", expect.objectContaining({ text: "", shapes: [{ kind: "arrow", points: [[0.1, 0.2], [1, 0]] }], sketch: expect.objectContaining({ mediaType: "image/png" }) }), true);
    proxy.setSketching("editor", "drawing");
    await report({ type: "sketch", sketch: null });
    expect(noted).toHaveBeenLastCalledWith("editor", undefined, true);
    expect(noted).toHaveBeenCalledTimes(3);
    proxy.setSketching("editor", "drawing");
    proxy.setSketching("editor", "off");
    await report({ type: "sketch", sketch: null });
    expect(noted).toHaveBeenCalledTimes(3);
    // F1 in the editor freezes the page for the notes alone.
    proxy.setSketching("editor", "note");
    let streamed = "";
    while (!streamed.includes('"sketch":"note"')) streamed += new TextDecoder().decode((await events.read()).value);
    expect(streamed).toContain('"sketch":"off"');
    // Only real JPEG or PNG pictures of a bounded size, bounded notes, and only on the note endpoint.
    expect((await report({ type: "sketch", sketch: { frame: { ...frame, image: png.replace("image/png", "image/jpeg") }, note: note() } })).status).toBe(400);
    expect((await report({ type: "sketch", sketch: { frame: { ...frame, image: "data:image/svg+xml;base64,PHN2Zy8+" }, note: note() } })).status).toBe(400);
    expect((await report({ type: "sketch", sketch: { frame: { ...frame, width: 0 }, note: note() } })).status).toBe(400);
    expect((await report({ type: "sketch", sketch: { frame, note: note({ text: "x".repeat(4001) }) } })).status).toBe(400);
    expect((await report({ type: "sketch", sketch: { frame, note: note({ shapes: [{ kind: "circle", points: [[0, 0]] }] }) } })).status).toBe(400);
    expect((await report({ type: "sketch", sketch: { frame, note: note() } }, false)).status).toBe(400);
    expect((await report({ type: "heartbeat" })).status).toBe(400);
    // A note's moment goes back to the page that asked, never to an agent's playtest page.
    expect(proxy.restore("editor", { level: 2 })).toBe(true);
    streamed = "";
    while (!streamed.includes('"restore"')) streamed += new TextDecoder().decode((await events.read()).value);
    expect(streamed).toContain('"restore":{"level":2}');
    expect(proxy.restore("nobody", { level: 2 })).toBe(false);
    // An agent's playtest page leaves no notes.
    const playtestHtml = await (await fetch(`${proxy.url}/level?__ohmygame_client=agent&__ohmygame_view=playtest`)).text();
    const playtestBridge = new URL(playtestHtml.match(/src="([^"]+bridge[^"]+)"/)![1], proxy.url).href;
    await (await fetch(`${playtestBridge}&events=1`)).body!.getReader().read();
    expect((await report({ type: "sketch", sketch: { frame, note: note() } }, true, playtestBridge)).status).toBe(200);
    expect(noted).toHaveBeenCalledTimes(3);
    expect(proxy.restore("agent", { level: 2 })).toBe(false);
    const script = await (await fetch(bridge)).text();
    expect(script).toContain("if (state.sketch === 'note') setSketching('drawing', false, false);");
    expect(script).toContain("window.requestAnimationFrame = function (callback) {");
    expect(script).toContain("if (event.code !== 'F1' || (friend && friend.feedback === false)) return;");
    expect(script).toContain("if (revision !== undefined && revision !== state.reload) reloadKeepingPlace();");
    expect(script).toContain("hot.on('vite:beforeFullReload', keepPlace);");
    expect(script).toContain("if (sketch || frozen || document.hidden || now < rewindDue || context.source === 'playtest') return;");
  });
  it("pushes static reloads immediately and replaces or closes document streams", async () => {
    const server = createServer((_incoming, outgoing) =>
      outgoing
        .writeHead(200, { "content-type": "text/html" })
        .end("<head></head>"),
    );
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    cleanups.push(
      () => new Promise<void>((resolve) => server.close(() => resolve())),
    );
    const proxy = await createPreviewProxy(
      `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
      () => {},
    );
    cleanups.push(() => proxy.close());
    const html = await (
      await fetch(`${proxy.url}/?__ohmygame_client=editor`)
    ).text();
    const bridge = new URL(
      html.match(/src="([^"]+bridge[^"]+)"/)![1],
      proxy.url,
    ).toString();
    const first = (await fetch(`${bridge}&events=1`)).body!.getReader();
    expect(new TextDecoder().decode((await first.read()).value)).toContain(
      '"reload":0',
    );
    const second = (await fetch(`${bridge}&events=1`)).body!.getReader();
    await second.read();
    expect((await first.read()).done).toBe(true);
    proxy.reload();
    expect(new TextDecoder().decode((await second.read()).value)).toContain(
      '"reload":1',
    );
    await fetch(bridge, {
      method: "POST",
      headers: { origin: proxy.url },
      body: JSON.stringify({ type: "close" }),
    });
    expect((await second.read()).done).toBe(true);
    expect(
      (
        await fetch(
          `${proxy.url}/__ohmygame_preview_bridge__.js?document=999&events=1`,
        )
      ).status,
    ).toBe(404);
    const script = await (await fetch(bridge)).text();
    expect(script).toContain("(() => {");
    expect(script).toContain("send({ type: 'resume' }).then(connectReload)");
  });

  it("forwards pages, binary assets, methods and module errors without changing project files", async () => {
    let broken = true;
    const image = Buffer.from([0, 255, 31, 99]);
    const compressedError = JSON.stringify({
      message: "Compressed module error",
    });
    const server = createServer((request, response) => {
      if (request.url === "/compressed.js") {
        response.writeHead(500, {
          "content-type": "application/json",
          "content-encoding": "gzip",
        });
        response.end(gzipSync(compressedError));
        return;
      }
      if (request.url === "/image") {
        response.end(image);
        return;
      }
      if (request.url === "/entry.js") {
        response.writeHead(broken ? 500 : 200, {
          "content-type": "application/json",
        });
        response.end(JSON.stringify({ message: "Missing style.css" }));
        return;
      }
      if (request.method === "POST") {
        request.pipe(response);
        return;
      }
      response.writeHead(200, {
        "content-type": "text/html",
        "content-length": "13",
      });
      response.end("<head></head>");
    });
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    cleanups.push(
      () => new Promise<void>((resolve) => server.close(() => resolve())),
    );
    const diagnostic = vi.fn();
    const proxy = await createPreviewProxy(
      `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
      diagnostic,
    );
    cleanups.push(() => proxy.close());
    const page = await fetch(proxy.url);
    expect(page.headers.get("content-length")).toBeNull();
    expect(await page.text()).toContain("/__ohmygame_preview_bridge__.js");
    expect(
      Buffer.from(await (await fetch(`${proxy.url}/image`)).arrayBuffer()),
    ).toEqual(image);
    expect(
      await (
        await fetch(proxy.url, { method: "POST", body: "request data" })
      ).text(),
    ).toBe("request data");
    expect((await fetch(`${proxy.url}/entry.js`)).status).toBe(500);
    await vi.waitFor(() =>
      expect(diagnostic).toHaveBeenLastCalledWith({
        kind: "compile",
        message: "Missing style.css",
      }),
    );
    broken = false;
    expect((await fetch(`${proxy.url}/entry.js`)).status).toBe(200);
    await vi.waitFor(() =>
      expect(diagnostic).toHaveBeenLastCalledWith(undefined),
    );
    expect(
      await (await fetch(`${proxy.url}/__ohmygame_preview_bridge__.js`)).text(),
    ).toContain("unhandledrejection");
    expect(await (await fetch(`${proxy.url}/compressed.js`)).text()).toBe(
      compressedError,
    );
  });

  it("preserves Vite compilation diagnostics, recovery, and its HMR WebSocket", async () => {
    // Windows runners name the temporary folder with a short 8.3 name, and Vite only serves files below the real path.
    const directory = await realpath(
      await mkdtemp(path.join(tmpdir(), "ohmygame-vite-isolation-")),
    );
    cleanups.push(() => rm(directory, { recursive: true, force: true }));
    await mkdir(path.join(directory, "src"));
    await writeFile(
      path.join(directory, "index.html"),
      '<html><head></head><body><script type="module" src="/src/main.ts"></script></body></html>',
    );
    await writeFile(
      path.join(directory, "src/main.ts"),
      'import "./style.css"; document.body.dataset.ready = "true";',
    );
    const vite = await createViteServer({
      configFile: false,
      root: directory,
      logLevel: "silent",
      server: { host: "127.0.0.1", port: 0 },
    });
    await vite.listen();
    cleanups.push(() => vite.close());
    const diagnostics: (PreviewDiagnostic | undefined)[] = [];
    const proxy = await createPreviewProxy(
      `http://127.0.0.1:${(vite.httpServer!.address() as AddressInfo).port}`,
      (diagnostic) => diagnostics.push(diagnostic),
    );
    cleanups.push(() => proxy.close());
    const page = await fetch(proxy.url);
    expect(page.status, await page.text()).toBe(200);
    expect((await fetch(`${proxy.url}/src/main.ts`)).status).toBe(500);
    expect(diagnostics.at(-1)?.message).toContain(
      'Failed to resolve import "./style.css"',
    );
    const client = await (await fetch(`${proxy.url}/@vite/client`)).text();
    const token = client.match(
      /(?:wsToken|webSocketToken)\s*=\s*"([^"]+)"/,
    )?.[1];
    expect(token).toBeTruthy();
    const socket = new WebSocket(
      `${proxy.url.replace("http:", "ws:")}/?token=${token}`,
      "vite-hmr",
    );
    cleanups.push(async () => socket.close());
    const messages: string[] = [];
    socket.addEventListener("message", (event) =>
      messages.push(String(event.data)),
    );
    await vi.waitFor(() =>
      expect(
        messages.some((message) => message.includes('"type":"connected"')),
      ).toBe(true),
    );
    await writeFile(
      path.join(directory, "src/style.css"),
      "body { color: red; }",
    );
    await vi.waitFor(async () =>
      expect((await fetch(`${proxy.url}/src/main.ts`)).status).toBe(200),
    );
    expect(diagnostics.at(-1)).toBeUndefined();
    await vi.waitFor(() =>
      expect(
        messages.some((message) => /full-reload|update/.test(message)),
      ).toBe(true),
    );
  });

  it("clears removed-module errors on navigation and HMR and rejects late or foreign browser reports", async () => {
    let finishOldRequest!: () => void;
    const oldRequestStarted = new Promise<void>((resolve) => {
      finishOldRequest = resolve;
    });
    let respondToOldRequest!: () => void;
    const server = createServer((incoming, outgoing) => {
      if (incoming.url === "/slow.js") {
        finishOldRequest();
        respondToOldRequest = () => {
          outgoing.writeHead(500, { "content-type": "application/json" });
          outgoing.end(JSON.stringify({ message: "Late old-page error" }));
        };
      } else if (incoming.url === "/removed.js") {
        outgoing.writeHead(500, { "content-type": "application/json" });
        outgoing.end(JSON.stringify({ message: "Removed entry failed" }));
      } else {
        outgoing.writeHead(200, { "content-type": "text/html" });
        outgoing.end("<head></head><p>New document</p>");
      }
    });
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    cleanups.push(
      () => new Promise<void>((resolve) => server.close(() => resolve())),
    );
    const diagnostic = vi.fn();
    const proxy = await createPreviewProxy(
      `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
      diagnostic,
    );
    cleanups.push(() => proxy.close());
    const page = async () => {
      const html = await (await fetch(proxy.url)).text();
      return new URL(
        html.match(/src="([^"]+bridge[^"]+)"/)![1],
        proxy.url,
      ).toString();
    };
    const report = (bridge: string, value: unknown, origin = proxy.url) =>
      fetch(bridge, {
        method: "POST",
        headers: { origin, "content-type": "application/json" },
        body: JSON.stringify(value),
      });
    const oldBridge = await page();
    await (await fetch(`${proxy.url}/removed.js`)).text();
    expect(diagnostic).toHaveBeenLastCalledWith({
      kind: "compile",
      message: "Removed entry failed",
    });
    const oldResponse = fetch(`${proxy.url}/slow.js`);
    await oldRequestStarted;
    const bridge = await page();
    expect(diagnostic).toHaveBeenLastCalledWith(undefined);
    respondToOldRequest();
    await (await oldResponse).text();
    await report(oldBridge, {
      type: "diagnostic",
      diagnostic: { kind: "runtime", message: "Old document error" },
    });
    expect(diagnostic).toHaveBeenLastCalledWith(undefined);
    const runtimeError = { kind: "runtime", message: "Current document error" };
    expect(
      (
        await report(
          bridge,
          { type: "diagnostic", diagnostic: runtimeError },
          "https://unrelated.example",
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await report(bridge, {
          type: "diagnostic",
          diagnostic: { kind: "unknown", message: "Invalid" },
        })
      ).status,
    ).toBe(400);
    expect(
      (await report(bridge, { type: "diagnostic", diagnostic: runtimeError }))
        .status,
    ).toBe(200);
    expect(diagnostic).toHaveBeenLastCalledWith(runtimeError);
    await (await fetch(`${proxy.url}/removed.js`)).text();
    await report(bridge, { type: "diagnostic", diagnostic: null }); // Clear after a successful HMR update.
    expect(diagnostic).toHaveBeenLastCalledWith(undefined);
  });
});
