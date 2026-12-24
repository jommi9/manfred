// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { previewBridgeScript } from "../src/daemon/preview-proxy.js";

class FakeEvents {
  static latest: FakeEvents;
  readyState = 1;
  onopen?: () => void;
  onmessage?: (event: { data: string }) => void;
  constructor() { FakeEvents.latest = this; }
  close() {}
}

const nativeFrame = window.requestAnimationFrame;
const nativeCancel = window.cancelAnimationFrame;
afterEach(() => {
  window.requestAnimationFrame = nativeFrame;
  window.cancelAnimationFrame = nativeCancel;
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** The page's script beside a game with one canvas; `pixels` is what a shrunken picture of it reads as. */
function page() {
  vi.useFakeTimers();
  const covers: string[] = [];
  const log: string[] = [];
  const state = { pixels: new Uint8ClampedArray(16 * 9 * 4) };
  let queue = new Map<number, FrameRequestCallback>();
  let ids = 0;
  window.requestAnimationFrame = (callback) => { queue.set(ids += 1, callback); return ids; };
  window.cancelAnimationFrame = (id) => { queue.delete(id); };
  vi.stubGlobal("EventSource", FakeEvents);
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    if (url.includes("&cover=1")) covers.push(url);
    return new Response("{}");
  }));
  const game = document.createElement("canvas");
  game.getBoundingClientRect = () => ({ x: 0, y: 0, width: 800, height: 600 }) as DOMRect;
  document.body.append(game);
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    fillRect() {},
    drawImage: (source: unknown) => { if (source === game) log.push("copy"); },
    getImageData: () => ({ data: state.pixels }),
  } as never);
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((done) => done(new Blob(["picture"])));
  new Function(previewBridgeScript(1, { client: "editor", source: "editor" }))();
  const frame = () => {
    const due = queue;
    queue = new Map();
    const time = performance.now();
    for (const callback of due.values()) callback(time);
  };
  /** A second of the game: a frame, then the timers. */
  const second = async () => { frame(); await vi.advanceTimersByTimeAsync(1000); };
  return { covers, log, state, second, ask: () => FakeEvents.latest.onmessage?.({ data: JSON.stringify({ reload: 0, cover: true }) }) };
}

describe("the preview bridge's cover", () => {
  it("copies the game after the last of a frame's loops", async () => {
    const { log, second } = page();
    const loop = (name: string) => { const draw = () => { log.push(name); window.requestAnimationFrame(draw); }; window.requestAnimationFrame(draw); };
    loop("rules");
    loop("view");
    const cancelled = window.requestAnimationFrame(() => log.push("never"));
    window.cancelAnimationFrame(cancelled);
    await second();
    await second();
    expect(log).toEqual(["rules", "view", "copy", "rules", "view", "copy"]);
  });

  it("sends one picture, when asked and once the game has shown something for a while", async () => {
    const { covers, state, second, ask } = page();
    const draw = () => { window.requestAnimationFrame(draw); };
    draw();
    for (let count = 0; count < 8; count += 1) await second();
    ask();
    // A loading screen of one colour isn't a cover, however long it takes.
    for (let count = 0; count < 150; count += 1) await second();
    expect(covers).toEqual([]);
    state.pixels[0] = 200;
    for (let count = 0; count < 3; count += 1) await second();
    expect(covers).toEqual([]);
    for (let count = 0; count < 10; count += 1) await second();
    expect(covers).toHaveLength(1);
  });
});
