import { randomUUID } from "node:crypto";
import {
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import {
  DEFAULT_MEMORY_PROFILE,
  LOW_MEMORY_PROFILE,
  isLowMemoryEnv,
  isLowMemoryFlag,
  type LowMemoryModeState,
} from "../shared/low-memory.js";

export const LOW_MEMORY_PREFERENCE_FILE = "low-memory-mode.json";

interface LowMemoryFile {
  version: 1;
  enabled: boolean;
}

function read(file: string): LowMemoryFile | undefined {
  try {
    const value = JSON.parse(readFileSync(file, "utf8"));
    if (!value || value.version !== 1 || typeof value.enabled !== "boolean") return undefined;
    return value;
  } catch {
    return undefined;
  }
}

/** Whether the saved launch preference enables low-memory mode; safe to call before `app.whenReady()`. */
export function readLowMemoryPreference(file: string): boolean {
  return read(file)?.enabled === true;
}

function write(file: string, value: LowMemoryFile): void {
  mkdirSync(path.dirname(file), { recursive: true });
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, `${JSON.stringify(value)}\n`, { mode: 0o600 });
    renameSync(temporary, file);
  } catch (cause) {
    try {
      rmSync(temporary, { force: true });
    } catch {
      /* Keep the write error. */
    }
    throw cause;
  }
}

/** Saves the launch preference; changes apply on the next app restart. */
export function setLowMemoryPreference(file: string, enabled: boolean): void {
  if (enabled) write(file, { version: 1, enabled: true });
  else rmSync(file, { force: true });
}

export interface LowMemoryLaunch {
  /** Fixed for this launch, even if Settings toggles the saved file before restarting. */
  readonly active: boolean;
  /** True when `--low-memory` or `OHMYGAME_LOW_MEMORY=1` forced this launch on. */
  readonly forcedByFlag: boolean;
  /** Current state reported to Settings. */
  state(): LowMemoryModeState;
  /** Persists the preference for future launches and returns the updated state. */
  setEnabled(enabled: boolean): LowMemoryModeState;
}

export function resolveLowMemoryLaunch(
  file: string,
  argv: readonly string[] = process.argv,
  env: NodeJS.ProcessEnv = process.env,
): LowMemoryLaunch {
  const forcedByFlag = isLowMemoryFlag(argv) || isLowMemoryEnv(env);
  const active = forcedByFlag || readLowMemoryPreference(file);
  return {
    active,
    forcedByFlag,
    state: () => ({
      enabled: readLowMemoryPreference(file),
      active,
      forcedByFlag,
    }),
    setEnabled: (enabled: boolean) => {
      setLowMemoryPreference(file, enabled);
      return {
        enabled: readLowMemoryPreference(file),
        active,
        forcedByFlag,
      };
    },
  };
}

export interface CommandLineLike {
  appendSwitch(name: string, value?: string): void;
  getSwitchValue?(name: string): string;
}

function appendDisabledFeatures(commandLine: CommandLineLike, features: readonly string[]): void {
  const existingDisabled = commandLine.getSwitchValue?.("disable-features")?.trim() ?? "";
  const disabledFeatures = new Set(
    existingDisabled.split(",").map((item) => item.trim()).filter(Boolean),
  );
  for (const feature of features) disabledFeatures.add(feature);
  commandLine.appendSwitch("disable-features", [...disabledFeatures].join(","));
}

/**
 * Zero-tradeoff Chromium switches applied on every desktop launch to eliminate
 * spare idle renderers and unused Chrome background services.
 * Must be called before `app.whenReady()`.
 */
export function applyDefaultMemoryCommandLineSwitches(commandLine: CommandLineLike): void {
  appendDisabledFeatures(commandLine, DEFAULT_MEMORY_PROFILE.disabledChromiumFeatures);
  commandLine.appendSwitch("disable-background-networking");
  commandLine.appendSwitch("disable-component-update");
  commandLine.appendSwitch("disable-domain-reliability");
}

/**
 * Applies Chromium switches that constrain renderer, GPU, and cache RAM.
 * Must be called before `app.whenReady()`.
 */
export function applyLowMemoryCommandLineSwitches(commandLine: CommandLineLike): void {
  applyDefaultMemoryCommandLineSwitches(commandLine);

  const existingJsFlags = commandLine.getSwitchValue?.("js-flags")?.trim() ?? "";
  const jsFlagParts = existingJsFlags ? [existingJsFlags] : [];
  if (!/(?:^|\s)--max-old-space-size(?:=|\s|$)/.test(existingJsFlags)) {
    jsFlagParts.push(`--max-old-space-size=${LOW_MEMORY_PROFILE.rendererMaxOldSpaceMb}`);
  }
  if (!/(?:^|\s)--optimize-for-size(?:\s|$)/.test(existingJsFlags)) {
    jsFlagParts.push("--optimize-for-size");
  }
  commandLine.appendSwitch("js-flags", jsFlagParts.join(" "));

  appendDisabledFeatures(commandLine, LOW_MEMORY_PROFILE.disabledChromiumFeatures);

  commandLine.appendSwitch("enable-low-end-device-mode");
  commandLine.appendSwitch("renderer-process-limit", String(LOW_MEMORY_PROFILE.rendererProcessLimit));
  commandLine.appendSwitch("force-gpu-mem-available-mb", String(LOW_MEMORY_PROFILE.gpuMemoryLimitMb));
  commandLine.appendSwitch("disk-cache-size", String(LOW_MEMORY_PROFILE.diskCacheSizeBytes));
  commandLine.appendSwitch("media-cache-size", String(LOW_MEMORY_PROFILE.mediaCacheSizeBytes));
}

/** Node CLI flags passed to the daemon child process (`ELECTRON_RUN_AS_NODE=1`) in low-memory mode. */
export function lowMemoryDaemonNodeArgs(): string[] {
  return [
    `--max-old-space-size=${LOW_MEMORY_PROFILE.daemonMaxOldSpaceMb}`,
    "--optimize-for-size",
  ];
}
