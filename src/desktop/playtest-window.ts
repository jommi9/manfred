// The hidden Electron process browser mode starts for `game_use`; see src/daemon/playtest-window.ts.
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { app } from "electron";
import { DEFAULT_MEMORY_PROFILE, isLowMemoryEnv, LOW_MEMORY_PROFILE } from "../shared/low-memory.js";
import { PLAYTEST_WINDOW_DATA_ENV, type PlaytestWindowMessage } from "../shared/playtest-window.js";
import { bindDesktopRequests } from "./desktop-requests.js";
import { GameRecorder } from "./game-recorder.js";
import { uploadGameRecording } from "./game-recording-upload.js";
import { applyDefaultMemoryCommandLineSwitches, applyLowMemoryCommandLineSwitches } from "./low-memory-mode.js";
import { ElectronPlaytestDriver } from "./playtest-driver.js";

const moduleDirectory = path.dirname(fileURLToPath(import.meta.url));
const lowMemory = isLowMemoryEnv();
// Never the desktop app's own folder, which it locks.
const data = process.env[PLAYTEST_WINDOW_DATA_ENV];
if (!data || !process.send) {
  console.error("Manfred's browser mode starts this process; it does nothing by itself.");
  app.exit(1);
} else {
  app.setPath("userData", data);
  // No Dock icon, and never in front of what the person is doing.
  if (process.platform === "darwin") app.setActivationPolicy("accessory");
  if (lowMemory) applyLowMemoryCommandLineSwitches(app.commandLine);
  else applyDefaultMemoryCommandLineSwitches(app.commandLine);
  // Between games there is no window; the daemon says when to stop.
  app.on("window-all-closed", () => {});
  process.once("disconnect", () => app.exit(0));
  // Not awaited: Electron becomes ready only once this module has finished.
  void app.whenReady().then(start);
}

function start(): void {
  const send = (message: PlaytestWindowMessage) => { if (process.connected) process.send?.(message); };
  let daemon: { url: string; token?: string } | undefined;
  process.on("message", (value: unknown) => {
    const message = value as PlaytestWindowMessage | null;
    if (message?.channel === "ohmygame:playtest-window-daemon") daemon = { url: message.url, token: message.token };
  });
  const recorder = new GameRecorder({
    hostUrl: pathToFileURL(path.join(moduleDirectory, "../renderer/game-recorder.html")).href,
    preloadPath: path.join(moduleDirectory, "game-recorder-preload.cjs"),
    save: async (file) => {
      if (!daemon) throw new Error("The game service is unavailable.");
      return uploadGameRecording(file, daemon);
    },
  });
  const driver = new ElectronPlaytestDriver(
    (state) => send({ channel: "ohmygame:playtest-window-state", state }),
    lowMemory ? LOW_MEMORY_PROFILE.playtestIdleTimeoutMs : DEFAULT_MEMORY_PROFILE.playtestIdleTimeoutMs,
    recorder,
    lowMemory ? { maxSessions: LOW_MEMORY_PROFILE.playtestMaxSessions, spellcheck: !LOW_MEMORY_PROFILE.disableSpellcheck } : {},
  );
  bindDesktopRequests(process, "ohmygame:playtest", (request, signal) => driver.request(request as Parameters<typeof driver.request>[0], signal));
  send({ channel: "ohmygame:playtest-window-ready" });
}
