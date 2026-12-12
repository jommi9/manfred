// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { playtestLinkScript } from "../src/daemon/playtest-link.js";
import { previewBridgeScript } from "../src/daemon/preview-proxy.js";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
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

  it("gives a friend the tuning values and panels that came with the link, and no note card when it's off", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}")));
    vi.stubGlobal("EventSource", class { close() {} });
    // The bar's shadow root is closed in the game; open here so the test can reach it.
    const attach = Element.prototype.attachShadow;
    vi.spyOn(Element.prototype, "attachShadow").mockImplementation(function (this: Element, init: ShadowRootInit) { return attach.call(this, { ...init, mode: "open" }); });
    const set = vi.fn();
    const onMessage = vi.fn();
    Object.assign(window, { __OHMYGAME_TUNING__: { set }, __OHMYGAME_PANEL__: { onMessage } });
    localStorage.clear();
    new Function(playtestLinkScript("abc", "b1", {
      feedback: false,
      tuning: [{ id: "speed", label: "Speed", value: 2, min: 0, max: 5, step: 0.5 }, { id: "fog", label: "Fog", value: true }],
      panels: [{ id: "hud", title: "Hitbox viewer" }],
    }))();
    const bar = [...document.documentElement.children].map((element) => element.shadowRoot).find((root) => root?.querySelector(".bar"))!;
    const buttons = () => [...bar.querySelectorAll("button")];
    expect(buttons().filter((button) => button.classList.contains("pill")).map((button) => button.textContent)).toEqual(["Tools"]);
    buttons()[0].click();
    expect(bar.querySelector<HTMLElement>(".drawer")!.hidden).toBe(false);

    const slider = bar.querySelector<HTMLInputElement>("input[type=range]")!;
    slider.value = "3.5";
    slider.dispatchEvent(new Event("input"));
    expect(set).toHaveBeenCalledWith("speed", 3.5);
    expect(JSON.parse(localStorage.getItem("ohmygame:playtest-tuning:/p/abc/")!)).toEqual({ speed: 3.5 });

    // The frame loads nothing here: only where it points matters.
    const sources: string[] = [];
    vi.spyOn(HTMLIFrameElement.prototype, "src", "set").mockImplementation((value: string) => { sources.push(value); });
    buttons().find((button) => button.textContent === "Hitbox viewer")!.click();
    const frame = bar.querySelector("iframe")!;
    expect(frame.getAttribute("sandbox")).toBe("allow-scripts allow-forms");
    expect(sources).toEqual([expect.stringMatching(/\/p\/abc\/__ohmygame_playtest__\/panels\/hud\.html$/)]);
    window.dispatchEvent(new MessageEvent("message", { data: { type: "manfred:panel:to-game", panelId: "hud", payload: { show: true } }, source: frame.contentWindow }));
    expect(onMessage).toHaveBeenCalledWith("hud", { show: true });
    // A message from anywhere else is not the panel's.
    window.dispatchEvent(new MessageEvent("message", { data: { type: "manfred:panel:to-game", panelId: "hud", payload: { show: false } }, source: window }));
    expect(onMessage).toHaveBeenCalledTimes(1);

    const f1 = new KeyboardEvent("keydown", { code: "F1", cancelable: true });
    window.dispatchEvent(f1);
    expect(f1.defaultPrevented).toBe(false);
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
