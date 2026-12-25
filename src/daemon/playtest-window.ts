import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { WEB_GAME_USE_CAPABILITIES, type GameRuntimeAdapter, type PlaytestRequest, type PlaytestResult } from "../shared/playtest.js";
import { PLAYTEST_WINDOW_DATA_ENV, type PlaytestWindowMessage } from "../shared/playtest-window.js";
import { ProcessPlaytestDriver } from "./playtest-driver.js";

const START_TIMEOUT_MS = 30_000;
/** How long the window process stays once no game is open: long enough for an agent's next look, and to save a recording. */
const IDLE_MS = 60_000;
const EXIT_TIMEOUT_MS = 5_000;
const MAX_OUTPUT_CHARS = 2_000;

export interface PlaytestWindowOptions {
  start: () => ChildProcess;
  /** Where the window saves recordings. */
  daemon: () => { url: string; token?: string };
  startTimeoutMs?: number;
  idleMs?: number;
}

interface Running {
  child: ChildProcess;
  driver: ProcessPlaytestDriver;
}

/**
 * `game_use` in browser mode: the desktop app's hidden game windows, in an
 * Electron process of their own that starts with the first game an agent
 * opens and stops once none has been open for a while.
 */
export class PlaytestWindowDriver implements GameRuntimeAdapter {
  readonly capabilities = WEB_GAME_USE_CAPABILITIES;
  #running?: Promise<Running>;
  #child?: ChildProcess;
  #requests = 0;
  #games = 0;
  #idle?: NodeJS.Timeout;
  #closed = false;

  constructor(private readonly options: PlaytestWindowOptions) {}

  get available(): boolean {
    return !this.#closed;
  }

  async request(request: PlaytestRequest, signal?: AbortSignal): Promise<PlaytestResult> {
    if (this.#closed) throw new Error("Game use is not available in this environment");
    signal?.throwIfAborted();
    if (!this.#running) {
      // Its games ended with the process, so there is nothing to start one for.
      if (request.operation === "close" || request.operation === "closeAll") return { operation: request.operation };
      if (request.operation !== "open") throw new Error("This game session has ended; open the game again");
    }
    clearTimeout(this.#idle);
    this.#requests += 1;
    try {
      const { driver } = await (this.#running ??= this.#start());
      return await driver.request(request, signal);
    } finally {
      this.#requests -= 1;
      this.#stopWhenIdle();
    }
  }

  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#stop();
  }

  async #start(): Promise<Running> {
    const child = this.options.start();
    this.#child = child;
    this.#games = 0;
    let output = "";
    child.stderr?.setEncoding("utf8").on("data", (chunk: string) => { output = (output + chunk).slice(-MAX_OUTPUT_CHARS); });
    const ended = () => {
      if (this.#child !== child) return;
      this.#child = undefined;
      this.#running = undefined;
      this.#games = 0;
      clearTimeout(this.#idle);
    };
    child.once("exit", ended);
    child.on("message", (value: unknown) => {
      const message = value as PlaytestWindowMessage | null;
      if (message?.channel !== "ohmygame:playtest-window-state" || this.#child !== child) return;
      this.#games = message.state.activeSessions;
      this.#stopWhenIdle();
    });
    try {
      await new Promise<void>((resolve, reject) => {
        const fail = (reason: string) => reject(new Error(`The game window could not start: ${reason}${output.trim() ? `\n${output.trim()}` : ""}`));
        const timer = setTimeout(() => fail("it took too long"), this.options.startTimeoutMs ?? START_TIMEOUT_MS);
        const settle = () => {
          clearTimeout(timer);
          child.off("message", onMessage);
          child.off("exit", onExit);
        };
        const onMessage = (value: unknown) => {
          if ((value as PlaytestWindowMessage | null)?.channel !== "ohmygame:playtest-window-ready") return;
          settle();
          resolve();
        };
        const onExit = (code: number | null, exitSignal: string | null) => { settle(); fail(`it stopped (${exitSignal ?? code})`); };
        child.on("message", onMessage);
        child.once("exit", onExit);
        // Also keeps a later error, such as a kill that failed, from ending the daemon.
        child.on("error", (cause) => { settle(); fail(cause.message); });
      });
    } catch (cause) {
      if (this.#child === child) this.#stop();
      throw cause;
    }
    child.send({ channel: "ohmygame:playtest-window-daemon", ...this.options.daemon() } satisfies PlaytestWindowMessage, () => {});
    return { child, driver: new ProcessPlaytestDriver(child as ConstructorParameters<typeof ProcessPlaytestDriver>[0]) };
  }

  #stopWhenIdle(): void {
    clearTimeout(this.#idle);
    if (!this.#child || this.#requests || this.#games) return;
    this.#idle = setTimeout(() => this.#stop(), this.options.idleMs ?? IDLE_MS);
    this.#idle.unref?.();
  }

  #stop(): void {
    clearTimeout(this.#idle);
    const child = this.#child;
    const running = this.#running;
    this.#child = undefined;
    this.#running = undefined;
    this.#games = 0;
    void running?.then(({ driver }) => driver.close(), () => {});
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    // The window quits when the channel closes, as it does when this process ends.
    if (child.connected) child.disconnect();
    const kill = setTimeout(() => child.kill("SIGKILL"), EXIT_TIMEOUT_MS);
    kill.unref?.();
    child.once("exit", () => clearTimeout(kill));
  }
}

/** The driver for a checkout with Electron and a built window process; undefined where either is missing. */
export function playtestWindowDriver(repositoryRoot: string, dataDirectory: string, daemon: PlaytestWindowOptions["daemon"]): PlaytestWindowDriver | undefined {
  const entry = path.join(repositoryRoot, "dist", "desktop", "playtest-window.js");
  const electron = electronExecutable();
  if (!electron || !existsSync(entry)) return undefined;
  return new PlaytestWindowDriver({
    daemon,
    start: () => {
      const environment: NodeJS.ProcessEnv = { ...process.env, [PLAYTEST_WINDOW_DATA_ENV]: path.join(dataDirectory, "playtest-window") };
      delete environment.ELECTRON_RUN_AS_NODE;
      return spawn(electron, [entry], { env: environment, stdio: ["ignore", "ignore", "pipe", "ipc"] });
    },
  });
}

/** Electron's executable, without requiring its package, which downloads a missing one. */
function electronExecutable(): string | undefined {
  try {
    const directory = path.dirname(createRequire(import.meta.url).resolve("electron/package.json"));
    const executable = path.join(directory, "dist", readFileSync(path.join(directory, "path.txt"), "utf8").trim());
    return existsSync(executable) ? executable : undefined;
  } catch {
    return undefined;
  }
}
