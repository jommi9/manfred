import { describe, expect, it, vi } from "vitest";
import { IdleShutdown, webIdleShutdownMs } from "../src/daemon/idle-shutdown.js";

function setup(busy = () => false) {
  let now = 0;
  const onIdle = vi.fn();
  const idle = new IdleShutdown({ idleMs: 600_000, busy, onIdle, now: () => now });
  return { idle, onIdle, advance: (ms: number) => { now += ms; idle.check(); } };
}

describe("IdleShutdown", () => {
  it("stops once nothing has been open for the idle time, and only once", () => {
    const { onIdle, advance } = setup();
    advance(599_999);
    expect(onIdle).not.toHaveBeenCalled();
    advance(1);
    advance(600_000);
    expect(onIdle).toHaveBeenCalledOnce();
  });

  it("waits while a tab holds a request open, then counts from when it closed", () => {
    const { idle, onIdle, advance } = setup();
    const close = idle.opened();
    advance(3_600_000);
    expect(onIdle).not.toHaveBeenCalled();
    close();
    close(); // A second close changes nothing.
    advance(599_999);
    expect(onIdle).not.toHaveBeenCalled();
    advance(1);
    expect(onIdle).toHaveBeenCalledOnce();
  });

  it("waits while an agent works with no tab open", () => {
    let working = true;
    const { onIdle, advance } = setup(() => working);
    advance(3_600_000);
    expect(onIdle).not.toHaveBeenCalled();
    working = false;
    advance(599_999);
    expect(onIdle).not.toHaveBeenCalled();
    advance(1);
    expect(onIdle).toHaveBeenCalledOnce();
  });

  it("counts from the latest request, such as another agent's MCP call", () => {
    const { idle, onIdle, advance } = setup();
    advance(500_000);
    idle.opened()();
    advance(500_000);
    expect(onIdle).not.toHaveBeenCalled();
    advance(100_000);
    expect(onIdle).toHaveBeenCalledOnce();
  });
});

describe("webIdleShutdownMs", () => {
  it("defaults to ten minutes and turns off with 0 or a value it can't read", () => {
    expect(webIdleShutdownMs(undefined)).toBe(600_000);
    expect(webIdleShutdownMs("")).toBe(600_000);
    expect(webIdleShutdownMs("30")).toBe(1_800_000);
    expect(webIdleShutdownMs("0.5")).toBe(30_000);
    expect(webIdleShutdownMs("0")).toBeUndefined();
    expect(webIdleShutdownMs("never")).toBeUndefined();
  });
});
