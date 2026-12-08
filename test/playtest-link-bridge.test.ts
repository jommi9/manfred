// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { playtestLinkScript } from "../src/daemon/playtest-link.js";
import { previewBridgeScript } from "../src/daemon/preview-proxy.js";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("the bridge in a shared game", () => {
  it("tells nobody what its player does", async () => {
    const fetched = vi.fn(async () => new Response("{}"));
    const streams = vi.fn();
    const beacons = vi.fn(() => true);
    vi.stubGlobal("fetch", fetched);
    vi.stubGlobal("EventSource", class { constructor() { streams(); } close() {} });
    vi.stubGlobal("navigator", Object.assign(Object.create(navigator), { sendBeacon: beacons }));
    vi.useFakeTimers();
    new Function(playtestLinkScript("abc"))();
    history.pushState(null, "", "#level-2");
    window.dispatchEvent(new Event("pageshow"));
    window.dispatchEvent(new ErrorEvent("error", { message: "boom", error: new Error("boom") }));
    window.dispatchEvent(new Event("pagehide"));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetched).not.toHaveBeenCalled();
    expect(streams).not.toHaveBeenCalled();
    expect(beacons).not.toHaveBeenCalled();
  });

  it("is the preview's bridge, which still reports to its editor", async () => {
    const fetched = vi.fn(async () => new Response("{}"));
    vi.stubGlobal("fetch", fetched);
    vi.stubGlobal("EventSource", class { close() {} });
    vi.useFakeTimers();
    new Function(previewBridgeScript(1, { client: "editor", source: "editor" }))();
    await vi.advanceTimersByTimeAsync(0);
    expect(fetched).toHaveBeenCalled();
  });
});
