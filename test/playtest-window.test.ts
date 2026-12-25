import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PlaytestWindowDriver } from "../src/daemon/playtest-window.js";
import type { PlaytestIpcMessage, PlaytestRequest } from "../src/shared/playtest.js";

const OPEN: PlaytestRequest = { operation: "open", target: { runtime: "web", url: "http://127.0.0.1:1/" } };

/** The window process as the daemon sees it: it answers every request, counting the games open. */
class FakeWindow extends EventEmitter {
  connected = true;
  exitCode: number | null = null;
  signalCode: string | null = null;
  readonly stderr = new PassThrough();
  readonly sent: Array<{ channel: string }> = [];
  games = 0;
  kill = vi.fn();

  send(message: PlaytestIpcMessage, callback?: (error: Error | null) => void): boolean {
    this.sent.push(message);
    callback?.(null);
    if (message.channel !== "ohmygame:playtest-request") return true;
    const { operation } = message.request;
    if (operation === "open") this.games += 1;
    if (operation === "close") this.games -= 1;
    this.emit("message", { channel: "ohmygame:playtest-window-state", state: { visible: false, activeSessions: this.games } });
    this.emit("message", { channel: "ohmygame:playtest-response", id: message.id, result: { operation } });
    return true;
  }

  ready(): void { this.emit("message", { channel: "ohmygame:playtest-window-ready" }); }

  disconnect(): void {
    this.connected = false;
    this.emit("disconnect");
    this.exit(0);
  }

  exit(code: number): void {
    this.exitCode = code;
    this.connected = false;
    this.emit("exit", code, null);
  }
}

describe("the hidden game window of browser mode", () => {
  const windows: FakeWindow[] = [];
  const driver = (options: { startTimeoutMs?: number; idleMs?: number } = {}) => new PlaytestWindowDriver({
    start: () => { const window = new FakeWindow(); windows.push(window); return window as unknown as ChildProcess; },
    daemon: () => ({ url: "http://127.0.0.1:43120", token: "secret" }),
    ...options,
  });

  beforeEach(() => { vi.useFakeTimers(); windows.length = 0; });
  afterEach(() => { vi.useRealTimers(); });

  it("starts one process with the first game and tells it where recordings go before anything else", async () => {
    const playtests = driver();
    expect(playtests.available).toBe(true);
    await expect(playtests.request({ operation: "closeAll" })).resolves.toEqual({ operation: "closeAll" });
    expect(windows).toHaveLength(0);

    const opened = Promise.all([playtests.request(OPEN), playtests.request(OPEN)]);
    windows[0]!.ready();
    await expect(opened).resolves.toEqual([{ operation: "open" }, { operation: "open" }]);
    expect(windows).toHaveLength(1);
    expect(windows[0]!.sent[0]).toEqual({ channel: "ohmygame:playtest-window-daemon", url: "http://127.0.0.1:43120", token: "secret" });
    playtests.close();
  });

  it("stops the process once no game has been open for a while, and starts another for the next one", async () => {
    const playtests = driver({ idleMs: 1_000 });
    const opened = playtests.request(OPEN);
    windows[0]!.ready();
    await opened;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(windows[0]!.connected).toBe(true);

    await playtests.request({ operation: "close", sessionId: "a" });
    await vi.advanceTimersByTimeAsync(900);
    expect(windows[0]!.connected).toBe(true);
    await vi.advanceTimersByTimeAsync(200);
    expect(windows[0]!.connected).toBe(false);

    await expect(playtests.request({ operation: "inspect", sessionId: "a" })).rejects.toThrow("open the game again");
    const again = playtests.request(OPEN);
    windows[1]!.ready();
    await expect(again).resolves.toEqual({ operation: "open" });
    playtests.close();
  });

  it("says why the process could not start, and tries again the next time", async () => {
    const playtests = driver({ startTimeoutMs: 1_000 });
    const crashed = expect(playtests.request(OPEN)).rejects.toThrow(/could not start: it stopped \(1\)\nMissing X server/);
    windows[0]!.stderr.write("Missing X server");
    await vi.advanceTimersByTimeAsync(0);
    windows[0]!.exit(1);
    await crashed;

    const slow = expect(playtests.request(OPEN)).rejects.toThrow("it took too long");
    await vi.advanceTimersByTimeAsync(1_000);
    await slow;
    expect(windows[1]!.connected).toBe(false);

    const opened = playtests.request(OPEN);
    windows[2]!.ready();
    await expect(opened).resolves.toEqual({ operation: "open" });
    playtests.close();
  });

  it("starts over after the process crashed, and never after it was closed", async () => {
    const playtests = driver();
    const opened = playtests.request(OPEN);
    windows[0]!.ready();
    await opened;
    windows[0]!.exit(9);
    const again = playtests.request(OPEN);
    windows[1]!.ready();
    await again;
    playtests.close();
    expect(windows[1]!.connected).toBe(false);
    expect(playtests.available).toBe(false);
    await expect(playtests.request(OPEN)).rejects.toThrow("not available");
    expect(windows).toHaveLength(2);
  });
});
