import { migrateMediaSettingsAtStartup } from "./media-settings-startup.js";
import { acquireProfileOwnership } from "./profile-ownership.js";
import { ProcessBrowserDriver } from "./browser-driver.js";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { takeAccessToken } from "./access-token.js";
import { createApp } from "./app.js";
import { webIdleShutdownMs } from "./idle-shutdown.js";
import { ensureOhMyGamePiEnvironment } from "./pi-agent.js";
import { activateNetworkProxy } from "./proxy.js";
import { loadEnvironmentFiles } from "./environment.js";
import { NetworkSettingsService } from "./network-settings.js";
import { requestSystemProxy } from "./system-proxy-resolver.js";
import { ProcessPlaytestDriver } from "./playtest-driver.js";
import { playtestWindowDriver } from "./playtest-window.js";
import { PLUGIN_INDEX_URL } from "./plugin-market.js";
import { isLocalDebugEnabled, isLoopbackHostname } from "../shared/local-debug.js";
import { isLowMemoryEnv, isLowMemoryFlag } from "../shared/low-memory.js";
import type { ExternalMcpLauncher } from "../shared/external-mcp.js";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const development = process.argv.includes("--dev");
const serveWeb = process.argv.includes("--serve-web") || process.env.OHMYGAME_SERVE_WEB === "1";
const openBrowser = process.argv.includes("--open");
const mode = development ? "development" : "production";
loadEnvironmentFiles(repositoryRoot, mode);
// Processes the daemon starts inherit its environment, and none of them may call the daemon as the app.
const accessToken = await takeAccessToken(process.env, process.stdin);
const host = process.env.DAEMON_HOST ?? "127.0.0.1";
const port = Number(process.env.DAEMON_PORT ?? (serveWeb ? 43120 : 43110));
const webRendererDirectory = serveWeb
  ? path.resolve(process.env.OHMYGAME_WEB_RENDERER_DIR ?? path.join(repositoryRoot, "dist", "renderer"))
  : undefined;
if (webRendererDirectory && !existsSync(path.join(webRendererDirectory, "index.html"))) {
  console.error(`Built renderer not found at ${webRendererDirectory}. Run "bun run build:renderer" first.`);
  process.exit(1);
}
const lowMemoryMode = isLowMemoryFlag() || isLowMemoryEnv();
// Browser-only mode stops itself once its last tab has been closed for this long; 0 keeps it running.
const webIdleMs = webIdleShutdownMs(process.env.OHMYGAME_WEB_IDLE_MINUTES);
const dataDirectory = process.env.OHMYGAME_DATA_DIR ?? path.join(repositoryRoot, ".data");
const localExamplesDirectory = path.join(repositoryRoot, "resources", "examples");
const examplesDirectory = process.env.OHMYGAME_EXAMPLES_DIR ?? localExamplesDirectory;
const piAgentDirectory = process.env.PI_CODING_AGENT_DIR ?? path.join(dataDirectory, "pi-agent");
process.env.PI_CODING_AGENT_DIR = piAgentDirectory;
let app: ReturnType<typeof createApp> | undefined;
let shuttingDown = false;
const playtestDriver = process.env.OHMYGAME_PLAYTEST_IPC === "1" && process.connected
  ? new ProcessPlaytestDriver()
  // A browser tab can't open and drive a game's window, so browser mode starts one when an agent needs it.
  : serveWeb ? playtestWindowDriver(repositoryRoot, dataDirectory, () => ({ url: `http://${host}:${port}`, token: accessToken })) : undefined;
const shutdown = async () => {
  if (shuttingDown) return;
  shuttingDown = true;
  try {
    await app?.close();
    process.exit(0);
  } catch (error) {
    console.error("Could not close the daemon cleanly", error);
    process.exit(1);
  }
};
process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
process.on("message", (value: unknown) => {
  const { channel, id } = (value ?? {}) as { channel?: string; id?: number };
  if (channel === "ohmygame:prepare-editor-shutdown") {
    process.send?.({ channel: "ohmygame:editor-shutdown-result", id, editor: app?.prepareEditorShutdown() });
  }
  if (channel === "ohmygame:cancel-editor-shutdown") app?.cancelEditorShutdown();
  if (channel === "ohmygame:shutdown")
    void shutdown();
});

try {
  // Own settings before Pi setup, eager plugin loading or any profile migration.
  // Keep ownership through asynchronous shutdown; crash/kill releases OS locks too.
  const releaseProfile = acquireProfileOwnership([dataDirectory, piAgentDirectory]);
  process.once("exit", releaseProfile);
  // Before createApp's eager plugin indexing or any settings caches exist.
  const migrations = await migrateMediaSettingsAtStartup(dataDirectory, process.env.OHMYGAME_SAFE_MODE === "1");
  for (const [name, result] of Object.entries(migrations)) {
    if (result.status === "deferred") console.warn(`${name} settings migration deferred:`, result.reasons.join(", "));
    else if (result.status === "migrated") console.info(`${name} settings migrated to the verified Beta plugin`);
  }
  const committed = (result: typeof migrations.minimax) => result.status === "migrated" || result.status === "committed";
  const networkSettings = new NetworkSettingsService(dataDirectory, {
    environment: process.env,
    initialSystemProxy: process.env.OHMYGAME_SYSTEM_PROXY,
    resolveSystemProxy: process.connected ? requestSystemProxy : undefined,
  });
  await networkSettings.load();
  activateNetworkProxy(networkSettings.runtime());
  try {
    await ensureOhMyGamePiEnvironment(piAgentDirectory);
  } catch (error) {
    console.warn("Could not initialize the Manfred Pi environment; continuing without managed MCP configuration.", error);
  }
  app = createApp({
    dataDirectory,
    minimaxSettingsMigrated: committed(migrations.minimax),
    seedanceSettingsMigrated: committed(migrations.seedance),
    elevenlabsSettingsMigrated: committed(migrations.elevenlabs),
    doubaoSettingsMigrated: committed(migrations.doubao),
    model3DMigrations: [migrations.meshy, migrations.tripo, migrations.hyper3d].flatMap(result => "migration" in result ? [result.migration] : []),
    networkSettings,
    piAgentDirectory,
    bundledPluginsDirectory: process.env.OHMYGAME_BUNDLED_PLUGINS_DIR,
    pluginUiDirectory: process.env.OHMYGAME_PLUGIN_UI_DIR,
    ...(process.env.OHMYGAME_SAFE_MODE === "1" ? { pluginSafeMode: true } : {}),
    ...(lowMemoryMode ? { lowMemoryMode: true } : {}),
    ...(webRendererDirectory ? { webRendererDirectory } : {}),
    ...(serveWeb && webIdleMs ? {
      idleShutdown: {
        idleMs: webIdleMs,
        onIdle: () => {
          console.info(`No Manfred tab has been open for ${webIdleMs / 60_000} minutes; stopping. Open Manfred again to start it.`);
          void shutdown();
        },
      },
    } : {}),
    pluginIndexUrl: process.env.OHMYGAME_PLUGIN_INDEX_URL ?? PLUGIN_INDEX_URL,
    ...(process.env.OHMYGAME_PLUGIN_UI_PORT ? { pluginUiPort: Number(process.env.OHMYGAME_PLUGIN_UI_PORT) } : {}),
    preinstalledPluginsDirectory: process.env.OHMYGAME_PREINSTALLED_PLUGINS_DIR
      ?? path.join(repositoryRoot, ".runtime", "preinstalled-plugins"),
    examplesDirectory,
    ...(examplesDirectory === localExamplesDirectory
      ? { preparedExamplesDirectory: path.join(repositoryRoot, ".runtime", "examples") }
      : {}),
    accessToken,
    allowedOrigins: (process.env.OHMYGAME_ALLOWED_ORIGINS ?? "")
      .split(",")
      .map((origin) => origin.trim())
      .filter(Boolean),
    // Browser development reaches the daemon through the renderer's proxy,
    // so no origin is allowed, but the renderer still frames plugin pages.
    ...(process.env.OHMYGAME_PLUGIN_FRAME_ANCESTORS
      ? { pluginFrameAncestors: process.env.OHMYGAME_PLUGIN_FRAME_ANCESTORS.split(",") }
      : serveWeb && !process.env.OHMYGAME_ALLOWED_ORIGINS
        ? { pluginFrameAncestors: [`http://${host}:${port}`, `http://localhost:${port}`] }
        : development && !process.env.OHMYGAME_ALLOWED_ORIGINS
          ? { pluginFrameAncestors: ["http://127.0.0.1:43120", "http://localhost:43120"] }
          : {}),
    logger: true,
    logDirectory: process.env.OHMYGAME_LOG_DIR,
    publishApiUrl: process.env.CLOUD_API_URL ?? process.env.PUBLISH_API_URL,
    localDebug: isLocalDebugEnabled(
      development && isLoopbackHostname(host),
      process.env.VITE_SUPABASE_URL,
      process.env.VITE_SUPABASE_PUBLISHABLE_KEY,
    ),
    playtestDriver,
    browserDriver: process.env.OHMYGAME_BROWSER_IPC === "1" && process.connected ? new ProcessBrowserDriver() : undefined,
    ...externalAgentOptions(),
  });
  await app.listen({ host, port });
  if (serveWeb) {
    const url = `http://${host}:${port}/`;
    console.info(`Manfred web UI listening at ${url}${lowMemoryMode ? " (low-memory mode)" : ""}`);
    if (openBrowser) openUrlInBrowser(url);
  }
} catch (error) {
  if (app) app.log.error(error); else console.error(error);
  await app?.close();
  process.exit(1);
}

/** The launcher and Skill the desktop app ships, read once and kept from the processes the daemon starts. */
function externalAgentOptions(): { externalMcpLauncher?: ExternalMcpLauncher; externalAgentSkillDirectory?: string } {
  const launcher = process.env.OHMYGAME_EXTERNAL_MCP_LAUNCHER;
  const skill = process.env.OHMYGAME_EXTERNAL_SKILL_DIR;
  delete process.env.OHMYGAME_EXTERNAL_MCP_LAUNCHER;
  delete process.env.OHMYGAME_EXTERNAL_SKILL_DIR;
  return {
    ...(launcher ? { externalMcpLauncher: JSON.parse(launcher) as ExternalMcpLauncher } : {}),
    ...(skill ? { externalAgentSkillDirectory: skill } : {}),
  };
}

function openUrlInBrowser(url: string): void {
  const [command, args] = process.platform === "darwin"
    ? ["open", [url]]
    : process.platform === "win32"
      ? ["cmd", ["/c", "start", "", url]]
      : ["xdg-open", [url]];
  const child = spawn(command, args, { stdio: "ignore", detached: true });
  child.on("error", () => {});
  child.unref();
}
