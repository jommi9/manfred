import { createServer } from "node:http";
import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AgentPanels } from "../src/daemon/agent-panels.js";
import { createPreviewProxy } from "../src/daemon/preview-proxy.js";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

describe("AgentPanels", () => {
  it("lists panels, inlines local CSS/JS, injects window.manfredPanel, and supports removal", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "manfred-panels-"));
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    const project = { id: "proj-1", workspacePath: dir };
    const panelDir = path.join(dir, ".ohmygame/panels/flight-config");
    await mkdir(panelDir, { recursive: true });
    await writeFile(path.join(panelDir, "panel.json"), JSON.stringify({ title: "Flight Config", description: "Live wing physics" }));
    await writeFile(path.join(panelDir, "style.css"), "body { color: white; }");
    await writeFile(path.join(panelDir, "panel.js"), "console.log('ready');");
    await writeFile(
      path.join(panelDir, "index.html"),
      '<!doctype html><html><head><link rel="stylesheet" href="style.css"></head><body><h1>Flight</h1><script src="panel.js"></script></body></html>',
    );
    // Invalid folder name and missing index.html are ignored.
    await mkdir(path.join(dir, ".ohmygame/panels/Bad Name"), { recursive: true });
    await mkdir(path.join(dir, ".ohmygame/panels/empty-panel"), { recursive: true });

    const store = new AgentPanels();
    const list = await store.list(project);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ id: "flight-config", title: "Flight Config", description: "Live wing physics", entry: "index.html" });

    const loaded = await store.readHtml(project, "flight-config");
    expect(loaded).toBeDefined();
    expect(loaded!.html).toContain("window.manfredPanel=");
    expect(loaded!.html).toContain("<style>body { color: white; }</style>");
    expect(loaded!.html).toContain("<script>console.log('ready');</script>");

    expect(await store.remove(project, "flight-config")).toBe(true);
    expect(await store.list(project)).toEqual([]);
  });

  it("refuses symlink escapes outside the panel folder", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "manfred-panels-escape-"));
    const outside = await mkdtemp(path.join(tmpdir(), "manfred-outside-"));
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    cleanups.push(() => rm(outside, { recursive: true, force: true }));
    await writeFile(path.join(outside, "secret.js"), "alert('secret');");

    const panelDir = path.join(dir, ".ohmygame/panels/checker");
    await mkdir(panelDir, { recursive: true });
    await symlink(path.join(outside, "secret.js"), path.join(panelDir, "leak.js"));
    await writeFile(path.join(panelDir, "index.html"), '<script src="leak.js"></script>');

    const store = new AgentPanels();
    const loaded = await store.readHtml({ id: "p", workspacePath: dir }, "checker");
    expect(loaded?.html).not.toContain("alert('secret')");
  });
});

describe("preview proxy panel messaging", () => {
  it("relays panel messages bidirectionally for the person's page and blocks AI playtest pages", async () => {
    const server = createServer((_incoming, outgoing) => outgoing.writeHead(200, { "content-type": "text/html" }).end("<html><body>game</body></html>"));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    cleanups.push(() => new Promise<void>((resolve) => server.close(() => resolve())));

    const onPanelMessage = vi.fn();
    const proxy = await createPreviewProxy(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, vi.fn(), { onPanelMessage });
    cleanups.push(() => proxy.close());

    const open = async (view: string) => {
      const html = await (await fetch(`${proxy.url}/?__ohmygame_client=${view}&__ohmygame_view=${view}`)).text();
      const bridge = new URL(html.match(/src="([^"]+bridge[^"]+)"/)![1], proxy.url).href;
      const controller = new AbortController();
      cleanups.push(async () => controller.abort());
      const events = (await fetch(`${bridge}&events=1`, { signal: controller.signal })).body!.getReader();
      const next = async () => JSON.parse(new TextDecoder().decode((await events.read()).value).replace(/^data: /, ""));
      const post = (body: unknown) => fetch(bridge, { method: "POST", headers: { origin: proxy.url }, body: JSON.stringify(body) });
      return { next, post };
    };

    const editor = await open("editor");
    const testPage = await open("playtest");
    await editor.next();
    await testPage.next();

    // Panel -> Game reaches editor page, never playtest page.
    expect(proxy.sendPanelMessage("editor", "flight-config", { gravity: 6.5 })).toBe(true);
    expect((await editor.next()).panel).toEqual({ id: "flight-config", payload: { gravity: 6.5 } });
    expect(proxy.sendPanelMessage("playtest", "flight-config", { gravity: 6.5 })).toBe(false);

    // Game -> Panel is forwarded for editor page, ignored for playtest page.
    expect((await editor.post({ type: "panel", panel: { id: "flight-config", payload: { fps: 60 } } })).status).toBe(200);
    expect((await testPage.post({ type: "panel", panel: { id: "flight-config", payload: { fps: 999 } } })).status).toBe(200);
    expect(onPanelMessage).toHaveBeenCalledTimes(1);
    expect(onPanelMessage).toHaveBeenCalledWith("editor", "flight-config", { fps: 60 });
  });
});
