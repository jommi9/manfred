import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import Fastify from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { registerWebRendererRoutes, rewriteWebApiUrl } from "../src/daemon/web-renderer.js";
import {
  applyDefaultMemoryCommandLineSwitches,
  applyLowMemoryCommandLineSwitches,
  lowMemoryDaemonNodeArgs,
  readLowMemoryPreference,
  resolveLowMemoryLaunch,
  setLowMemoryPreference,
} from "../src/desktop/low-memory-mode.js";
import {
  DEFAULT_MEMORY_PROFILE,
  LOW_MEMORY_CLI_FLAG,
  LOW_MEMORY_ENV_VAR,
  LOW_MEMORY_PROFILE,
  appendNodeMemoryOptions,
  isLowMemoryEnv,
  isLowMemoryFlag,
} from "../src/shared/low-memory.js";

let directory: string;
let file: string;

beforeEach(async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), "ohmygame-low-memory-"));
  file = path.join(directory, "low-memory-mode.json");
});

afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

describe("low-memory launch preference and flags", () => {
  it("reads disabled when the file is missing or malformed", async () => {
    expect(readLowMemoryPreference(file)).toBe(false);
    await writeFile(file, "not json");
    expect(readLowMemoryPreference(file)).toBe(false);
    await writeFile(file, JSON.stringify({ version: 2, enabled: true }));
    expect(readLowMemoryPreference(file)).toBe(false);
  });

  it("writes and clears the preference file cleanly", async () => {
    setLowMemoryPreference(file, true);
    expect(readLowMemoryPreference(file)).toBe(true);
    expect(JSON.parse(await readFile(file, "utf8"))).toEqual({ version: 1, enabled: true });

    setLowMemoryPreference(file, false);
    expect(existsSync(file)).toBe(false);
    expect(readLowMemoryPreference(file)).toBe(false);
  });

  it("resolves launch state from saved preference while keeping active fixed for the current launch", () => {
    const launch = resolveLowMemoryLaunch(file, ["electron", "."], {});
    expect(launch.active).toBe(false);
    expect(launch.forcedByFlag).toBe(false);
    expect(launch.state()).toEqual({ enabled: false, active: false, forcedByFlag: false });

    expect(launch.setEnabled(true)).toEqual({ enabled: true, active: false, forcedByFlag: false });
    expect(launch.active).toBe(false);

    const nextLaunch = resolveLowMemoryLaunch(file, ["electron", "."], {});
    expect(nextLaunch.active).toBe(true);
    expect(nextLaunch.forcedByFlag).toBe(false);
    expect(nextLaunch.state()).toEqual({ enabled: true, active: true, forcedByFlag: false });
  });

  it("forces low-memory mode via CLI flag or environment variable without mutating the saved preference", () => {
    expect(isLowMemoryFlag(["electron", ".", LOW_MEMORY_CLI_FLAG])).toBe(true);
    expect(isLowMemoryFlag(["electron", "."])).toBe(false);
    expect(isLowMemoryEnv({ [LOW_MEMORY_ENV_VAR]: "1" })).toBe(true);
    expect(isLowMemoryEnv({ [LOW_MEMORY_ENV_VAR]: "true" })).toBe(true);
    expect(isLowMemoryEnv({ [LOW_MEMORY_ENV_VAR]: "0" })).toBe(false);

    const byFlag = resolveLowMemoryLaunch(file, ["electron", ".", LOW_MEMORY_CLI_FLAG], {});
    expect(byFlag.state()).toEqual({ enabled: false, active: true, forcedByFlag: true });
    expect(existsSync(file)).toBe(false);

    const byEnv = resolveLowMemoryLaunch(file, ["electron", "."], { [LOW_MEMORY_ENV_VAR]: "1" });
    expect(byEnv.state()).toEqual({ enabled: false, active: true, forcedByFlag: true });
  });

  it("applies zero-tradeoff default Chromium memory switches without low-memory caps", () => {
    const switches = new Map<string, string | undefined>([
      ["disable-features", "ExistingFeature"],
    ]);
    applyDefaultMemoryCommandLineSwitches({
      getSwitchValue: (name) => switches.get(name) ?? "",
      appendSwitch: (name, value) => { switches.set(name, value); },
    });

    expect(switches.get("disable-features")?.split(",")).toEqual([
      "ExistingFeature",
      ...DEFAULT_MEMORY_PROFILE.disabledChromiumFeatures,
    ]);
    expect(switches.has("disable-background-networking")).toBe(true);
    expect(switches.has("disable-component-update")).toBe(true);
    expect(switches.has("disable-domain-reliability")).toBe(true);
    expect(switches.has("enable-low-end-device-mode")).toBe(false);
    expect(switches.has("js-flags")).toBe(false);
    expect(switches.has("renderer-process-limit")).toBe(false);
  });

  it("applies Chromium low-memory command-line switches and preserves existing caller values", () => {
    const switches = new Map<string, string | undefined>([
      ["js-flags", "--expose-gc"],
      ["disable-features", "ExistingFeature"],
    ]);
    applyLowMemoryCommandLineSwitches({
      getSwitchValue: (name) => switches.get(name) ?? "",
      appendSwitch: (name, value) => { switches.set(name, value); },
    });

    expect(switches.get("js-flags")).toBe(
      `--expose-gc --max-old-space-size=${LOW_MEMORY_PROFILE.rendererMaxOldSpaceMb} --optimize-for-size`,
    );
    expect(new Set(switches.get("disable-features")?.split(","))).toEqual(new Set([
      "ExistingFeature",
      ...DEFAULT_MEMORY_PROFILE.disabledChromiumFeatures,
      ...LOW_MEMORY_PROFILE.disabledChromiumFeatures,
    ]));
    expect(switches.has("enable-low-end-device-mode")).toBe(true);
    expect(switches.get("renderer-process-limit")).toBe(String(LOW_MEMORY_PROFILE.rendererProcessLimit));
    expect(switches.get("force-gpu-mem-available-mb")).toBe(String(LOW_MEMORY_PROFILE.gpuMemoryLimitMb));
    expect(switches.get("disk-cache-size")).toBe(String(LOW_MEMORY_PROFILE.diskCacheSizeBytes));
    expect(switches.get("media-cache-size")).toBe(String(LOW_MEMORY_PROFILE.mediaCacheSizeBytes));
    expect(switches.has("disable-background-networking")).toBe(true);
    expect(switches.has("disable-component-update")).toBe(true);
    expect(switches.has("disable-domain-reliability")).toBe(true);
  });

  it("builds daemon and child NODE_OPTIONS memory flags without duplicating existing caps", () => {
    expect(lowMemoryDaemonNodeArgs()).toEqual([
      `--max-old-space-size=${LOW_MEMORY_PROFILE.daemonMaxOldSpaceMb}`,
      "--optimize-for-size",
    ]);
    expect(appendNodeMemoryOptions(undefined, 256)).toBe("--max-old-space-size=256 --optimize-for-size");
    expect(appendNodeMemoryOptions("--max-old-space-size=512", 256)).toBe(
      "--max-old-space-size=512 --optimize-for-size",
    );
    expect(appendNodeMemoryOptions("--max-old-space-size=512 --optimize-for-size", 256)).toBe(
      "--max-old-space-size=512 --optimize-for-size",
    );
  });
});

describe("built web renderer mode", () => {
  it("rewrites /api URLs without touching static renderer paths", () => {
    expect(rewriteWebApiUrl("/api")).toBe("/");
    expect(rewriteWebApiUrl("/api/health")).toBe("/health");
    expect(rewriteWebApiUrl("/api/projects?limit=10")).toBe("/projects?limit=10");
    expect(rewriteWebApiUrl("/api?foo=1")).toBe("/?foo=1");
    expect(rewriteWebApiUrl("/")).toBe("/");
    expect(rewriteWebApiUrl("/assets/main.js")).toBe("/assets/main.js");
    expect(rewriteWebApiUrl("/api-docs")).toBe("/api-docs");
  });

  it("serves built HTML and hashed assets while blocking path traversal", async () => {
    const rendererDir = path.join(directory, "renderer");
    await mkdir(path.join(rendererDir, "assets"), { recursive: true });
    await writeFile(path.join(rendererDir, "index.html"), "<!doctype html><title>Manfred</title>");
    await writeFile(path.join(rendererDir, "assets", "app-abc.js"), "console.log('ok');");
    await writeFile(path.join(directory, "secret.txt"), "nope");

    const app = Fastify({ rewriteUrl: (request) => rewriteWebApiUrl(request.url ?? "/") });
    registerWebRendererRoutes(app, rendererDir);
    app.get("/health", async () => ({ status: "ok" }));

    try {
      const index = await app.inject({ method: "GET", url: "/" });
      expect(index.statusCode).toBe(200);
      expect(index.headers["content-type"]).toBe("text/html; charset=utf-8");
      expect(index.headers["cache-control"]).toBe("no-cache");
      expect(index.body).toContain("Manfred");

      const asset = await app.inject({ method: "GET", url: "/assets/app-abc.js" });
      expect(asset.statusCode).toBe(200);
      expect(asset.headers["content-type"]).toBe("text/javascript");
      expect(asset.headers["cache-control"]).toBe("public, max-age=31536000, immutable");
      expect(asset.body).toBe("console.log('ok');");

      const api = await app.inject({ method: "GET", url: "/api/health" });
      expect(api.statusCode).toBe(200);
      expect(api.json()).toEqual({ status: "ok" });

      const traversal = await app.inject({ method: "GET", url: "/assets/..%2F..%2Fsecret.txt" });
      expect(traversal.statusCode).toBe(404);
    } finally {
      await app.close();
    }
  });
});
