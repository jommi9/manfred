import { createServer } from "node:http";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createPreviewProxy, previewBridgeScript } from "../src/daemon/preview-proxy.js";
import {
  answerQuickAsk,
  collectQuickAskWorkspaceContext,
  QuickAskError,
  quickAskReport,
} from "../src/daemon/quick-ask.js";
import type { TextAnswerRequest, TextModel, TextModels } from "../src/daemon/text-models.js";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const TINY_JPEG = `data:image/jpeg;base64,${Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString("base64")}`;

describe("quickAskReport", () => {
  it("validates and bounds question, history, inputs, state, and frame", () => {
    expect(quickAskReport({ question: "   " })).toBeUndefined();
    const report = quickAskReport({
      question: "  Why is gravity so floaty?  ",
      path: "/level-2?debug=1",
      viewport: { width: 1280.4, height: 720.2 },
      history: [
        { role: "user", text: "First?" },
        { role: "assistant", text: "Answer." },
        { role: "system", text: "ignored" },
      ],
      inputs: [
        { t: -1.5, type: "keydown", code: "Space" },
        { t: 5, type: "keydown", code: "Space" },
      ],
      state: { y: 42, grounded: false },
      frame: { image: TINY_JPEG, width: 640, height: 360 },
    });
    expect(report).toMatchObject({
      question: "Why is gravity so floaty?",
      path: "/level-2?debug=1",
      viewport: { width: 1280, height: 720 },
      history: [
        { role: "user", text: "First?" },
        { role: "assistant", text: "Answer." },
      ],
      inputs: [{ t: -1.5, type: "keydown", code: "Space" }],
      state: { y: 42, grounded: false },
    });
    expect(report?.frame?.mediaType).toBe("image/jpeg");
  });
});

describe("collectQuickAskWorkspaceContext", () => {
  it("prioritizes keyword-matched source files and tuning.json while skipping ignored directories", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "manfred-quick-ask-"));
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    await mkdir(path.join(dir, "src"), { recursive: true });
    await mkdir(path.join(dir, "node_modules/pkg"), { recursive: true });
    await mkdir(path.join(dir, ".ohmygame/local"), { recursive: true });
    await writeFile(path.join(dir, "src/physics.ts"), "export const DRAGON_GRAVITY = 9.8;\nexport const FLAP_IMPULSE = 14;\n");
    await writeFile(path.join(dir, "src/audio.ts"), "export const VOLUME = 0.7;\n");
    await writeFile(path.join(dir, "tuning.json"), JSON.stringify({ gravity: 9.8 }));
    await writeFile(path.join(dir, "node_modules/pkg/index.js"), "export const DRAGON_GRAVITY = 999;\n");
    await writeFile(path.join(dir, ".ohmygame/local/secret.json"), "{}");

    const ctx = await collectQuickAskWorkspaceContext(dir, "Where is dragon gravity defined?");
    expect(ctx.files).toEqual(["src/audio.ts", "src/physics.ts", "tuning.json"]);
    expect(ctx.snippets[0]?.path).toBe("src/physics.ts");
    expect(ctx.snippets.some((s) => s.path === "tuning.json")).toBe(true);
  });
});

describe("answerQuickAsk", () => {
  it("grounds the prompt in workspace files, state, tuning, diagnostics, and frame when supported", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "manfred-quick-ask-ans-"));
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    await writeFile(path.join(dir, "main.js"), "const JUMP_SPEED = 420;\n");

    const seen: TextAnswerRequest[] = [];
    const fakeModel = {
      kind: "agent",
      ref: { provider: "claude-code-cli", id: "claude-haiku" },
      name: "Claude Haiku",
      providerName: "Claude Code",
      images: true,
      model: {} as never,
    } as TextModel;
    const models = {
      choose: vi.fn().mockResolvedValue(fakeModel),
      answer: vi.fn().mockImplementation(async (_model: TextModel, request: TextAnswerRequest) => {
        seen.push(request);
        return { text: "JUMP_SPEED is 420 in main.js.", stopReason: "stop", usage: { input: 10, output: 8 } };
      }),
    } as unknown as TextModels;

    const report = quickAskReport({
      question: "What is jump speed?",
      state: { playerY: 12 },
      frame: { image: TINY_JPEG, width: 320, height: 180 },
    })!;
    const reply = await answerQuickAsk(
      models,
      { id: "proj-1", name: "Yeehaw", type: "web-game", workspacePath: dir },
      report,
      { tuning: { jumpSpeed: 460 }, diagnostics: [{ kind: "runtime", message: "minor warning" }] },
      new AbortController().signal,
    );

    expect(reply.answer).toBe("JUMP_SPEED is 420 in main.js.");
    expect(reply.model).toBe("Claude Haiku");
    expect(reply.provider).toBe("Claude Code");
    expect(seen).toHaveLength(1);
    const lastMessage = seen[0]!.messages[seen[0]!.messages.length - 1]!;
    expect(lastMessage.text).toContain("JUMP_SPEED = 420");
    expect(lastMessage.text).toContain("playerY");
    expect(lastMessage.text).toContain("jumpSpeed");
    expect(lastMessage.images).toHaveLength(1);
  });

  it("throws a 503 QuickAskError when no language model is configured", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "manfred-quick-ask-nomodel-"));
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    const models = { choose: vi.fn().mockResolvedValue(undefined) } as unknown as TextModels;
    const report = quickAskReport({ question: "Hello?" })!;
    await expect(
      answerQuickAsk(models, { id: "p", name: "Game", type: "web-game", workspacePath: dir }, report, {}, new AbortController().signal),
    ).rejects.toMatchObject({ statusCode: 503 });
  });
});

describe("preview proxy Quick Ask", () => {
  it("answers &ask=1 for the person's page, sends SSE quickAsk toggle, and blocks AI playtest pages and foreign origins", async () => {
    const server = createServer((_incoming, outgoing) => outgoing.writeHead(200, { "content-type": "text/html" }).end("<html><body>game</body></html>"));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    cleanups.push(() => new Promise<void>((resolve) => server.close(() => resolve())));

    const onQuickAsk = vi.fn().mockResolvedValue({
      answer: "Gravity is 9.8 in physics.ts.",
      model: "Claude Haiku",
      provider: "Claude Code",
      durationMs: 120,
    });
    const proxy = await createPreviewProxy(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, vi.fn(), { onQuickAsk });
    cleanups.push(() => proxy.close());

    const open = async (view: string) => {
      const html = await (await fetch(`${proxy.url}/?__ohmygame_client=${view}&__ohmygame_view=${view}`)).text();
      const bridge = new URL(html.match(/src="([^"]+bridge[^"]+)"/)![1], proxy.url).href;
      const controller = new AbortController();
      cleanups.push(async () => controller.abort());
      const events = (await fetch(`${bridge}&events=1`, { signal: controller.signal })).body!.getReader();
      const next = async () => JSON.parse(new TextDecoder().decode((await events.read()).value).replace(/^data: /, ""));
      return { bridge, next };
    };

    const editor = await open("editor");
    const testPage = await open("playtest");
    await editor.next();
    await testPage.next();

    // SSE toggle reaches editor page only.
    proxy.setQuickAsk("editor", true);
    expect((await editor.next()).quickAsk).toBe(true);
    proxy.setQuickAsk("playtest", true);
    const quiet = await Promise.race([testPage.next(), new Promise((resolve) => setTimeout(resolve, 80, "quiet"))]);
    expect(quiet).toBe("quiet");

    // Editor page gets a Quick Ask answer.
    const ok = await fetch(`${editor.bridge}&ask=1`, {
      method: "POST",
      headers: { origin: proxy.url, "content-type": "application/json" },
      body: JSON.stringify({ question: "What is gravity?", path: "/" }),
    });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ answer: "Gravity is 9.8 in physics.ts.", model: "Claude Haiku" });
    expect(onQuickAsk).toHaveBeenCalledOnce();

    // Playtest page is refused.
    const refusedPlaytest = await fetch(`${testPage.bridge}&ask=1`, {
      method: "POST",
      headers: { origin: proxy.url, "content-type": "application/json" },
      body: JSON.stringify({ question: "Sneaky?" }),
    });
    expect(refusedPlaytest.status).toBe(403);

    // Foreign origin is refused.
    const refusedOrigin = await fetch(`${editor.bridge}&ask=1`, {
      method: "POST",
      headers: { origin: "http://evil.example", "content-type": "application/json" },
      body: JSON.stringify({ question: "Sneaky?" }),
    });
    expect(refusedOrigin.status).toBe(403);

    // Errors from onQuickAsk return their status code and message.
    onQuickAsk.mockRejectedValueOnce(new QuickAskError("No model", 503));
    const missingModel = await fetch(`${editor.bridge}&ask=1`, {
      method: "POST",
      headers: { origin: proxy.url, "content-type": "application/json" },
      body: JSON.stringify({ question: "Hello?" }),
    });
    expect(missingModel.status).toBe(503);
    expect(await missingModel.json()).toEqual({ error: "No model" });

    // Friend-mode bridge omits active Quick Ask handling.
    const friendScript = previewBridgeScript(0, undefined, { notes: "/~notes" });
    expect(friendScript).toContain("if (friend) return;");
  });
});
