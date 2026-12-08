/**
 * Super-aggressive low-memory launch profile shared by the desktop shell and daemon.
 *
 * Every cap and eviction timer lives here so individual levers can be tuned
 * cleanly as we gather real-world feedback.
 */
export const LOW_MEMORY_CLI_FLAG = "--low-memory";
export const LOW_MEMORY_ENV_VAR = "OHMYGAME_LOW_MEMORY";

export interface LowMemoryModeState {
  /** Saved launch preference (persisted for future launches). */
  enabled: boolean;
  /** Whether the currently running launch started in low-memory mode. */
  active: boolean;
  /** True when `--low-memory` or `OHMYGAME_LOW_MEMORY=1` forced this launch on. */
  forcedByFlag: boolean;
}

/**
 * Zero-tradeoff memory defaults applied on every desktop launch, even outside
 * low-memory mode.
 */
export const DEFAULT_MEMORY_PROFILE = Object.freeze({
  /** Unused Chromium services disabled on every launch (no spare empty renderer or Chromecast). */
  disabledChromiumFeatures: [
    "SpareRendererForSitePerProcess",
    "MediaRouter",
  ] as readonly string[],
  /** Maximum live WebContentsViews kept in the Browser panel (LRU); older tabs reload on demand. */
  browserMaxLiveTabs: 3,
  /** Idle timeout before closing an unused hidden agent playtest window (ms). */
  playtestIdleTimeoutMs: 90_000,
});

export const LOW_MEMORY_PROFILE = Object.freeze({
  /** Renderer/WebContents V8 heap ceiling (MB), paired with `--optimize-for-size`. */
  rendererMaxOldSpaceMb: 256,
  /** Maximum simultaneous Chromium renderer processes. */
  rendererProcessLimit: 2,
  /** Chromium GPU/Skia resource cache ceiling (MB) while keeping WebGL accelerated. */
  gpuMemoryLimitMb: 128,
  /** Chromium HTTP disk cache cap (bytes). */
  diskCacheSizeBytes: 16 * 1024 * 1024,
  /** Chromium media cache cap (bytes). */
  mediaCacheSizeBytes: 8 * 1024 * 1024,
  /** Chromium features disabled to eliminate spare renderers and BFCache snapshots. */
  disabledChromiumFeatures: [
    "BackForwardCache",
    "SpareRendererForSitePerProcess",
    "MediaRouter",
  ] as readonly string[],

  /** Daemon Node process V8 heap ceiling (MB), paired with `--optimize-for-size`. */
  daemonMaxOldSpaceMb: 256,
  /** Child preview dev-server Node heap ceiling (MB) injected via NODE_OPTIONS. */
  previewChildMaxOldSpaceMb: 256,
  /** Extension host Node heap ceiling (MB), down from 1024 MB. */
  extensionHostMaxHeapMb: 192,
  /** Idle timeout before stopping unused extension host processes (ms), down from 5 min. */
  extensionHostIdleMs: 15_000,

  /** Unused game previews kept warm when switching projects (down from 1). */
  previewMaxUnused: 0,
  /** Idle timeout before stopping an unleased preview server (ms). */
  previewIdleTimeoutMs: 15_000,
  /** Skip automatic preview startup when opening a project; start on demand instead. */
  disablePreviewAutoStart: true,

  /** Idle timeout before releasing in-memory agent sessions (ms), down from 15 min. */
  agentIdleSessionMs: 30_000,
  /** Sweep cadence for idle agent sessions (ms), down from 60 s. */
  agentIdleSessionSweepMs: 10_000,
  /** Also release idle external coding-agent CLI sessions (Claude Code, Codex, OpenCode). */
  releaseIdleCodingAgents: true,

  /** Maximum simultaneous hidden agent playtest windows (down from 4). */
  playtestMaxSessions: 1,
  /** Idle timeout before closing an agent playtest window (ms), down from 10 min. */
  playtestIdleTimeoutMs: 30_000,

  /** Destroy background browser tab WebContentsViews immediately on tab switch. */
  evictInactiveBrowserTabs: true,
  /** Destroy hidden embedded game preview WebContentsViews and recreate on demand. */
  evictHiddenGamePreview: true,
  /** Disable Chromium spellchecker dictionaries in renderers and embedded views. */
  disableSpellcheck: true,
  /** Use an opaque window on macOS instead of transparent sidebar vibrancy. */
  disableSidebarVibrancy: true,
  /** Skip Sentry & PostHog telemetry initialization in low-memory mode. */
  disableTelemetry: true,
});

export function isLowMemoryFlag(argv: readonly string[] = process.argv): boolean {
  return argv.includes(LOW_MEMORY_CLI_FLAG);
}

export function isLowMemoryEnv(env: NodeJS.ProcessEnv = process.env): boolean {
  const value = env[LOW_MEMORY_ENV_VAR]?.trim().toLowerCase();
  return value === "1" || value === "true" || value === "yes";
}

/**
 * Appends V8 heap-capping flags to a `NODE_OPTIONS` string without clobbering
 * an explicit `--max-old-space-size` the caller already configured.
 */
export function appendNodeMemoryOptions(
  existing: string | undefined,
  maxOldSpaceMb: number,
  optimizeForSize = true,
): string {
  const parts = existing?.trim() ? [existing.trim()] : [];
  const current = parts[0] ?? "";
  if (!/(?:^|\s)--max-old-space-size(?:=|\s|$)/.test(current)) {
    parts.push(`--max-old-space-size=${maxOldSpaceMb}`);
  }
  if (optimizeForSize && !/(?:^|\s)--optimize-for-size(?:\s|$)/.test(current)) {
    parts.push("--optimize-for-size");
  }
  return parts.join(" ");
}
