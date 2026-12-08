import { app } from "electron";
import { readFileSync } from "node:fs";
import path from "node:path";
import { initializeCrashReporting } from "./usage-data.cjs";

// Relaunching an app hidden in the tray must restore it, not start a second daemon.
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  initializeCrashReporting(readSentryDsn());
  void import("./main.js").catch((error) => {
    console.error(error);
    app.exit(1);
  });
}

function isLowMemoryBootstrap(): boolean {
  if (process.argv.includes("--low-memory")) return true;
  const env = process.env.OHMYGAME_LOW_MEMORY?.trim().toLowerCase();
  if (env === "1" || env === "true" || env === "yes") return true;
  try {
    const raw = JSON.parse(readFileSync(path.join(app.getPath("userData"), "low-memory-mode.json"), "utf8")) as {
      version?: unknown;
      enabled?: unknown;
    };
    return raw?.version === 1 && raw.enabled === true;
  } catch {
    return false;
  }
}

function readSentryDsn(): string | undefined {
  if (isLowMemoryBootstrap()) return undefined;
  const configured = process.env.SENTRY_DSN?.trim();
  if (configured) return configured;
  if (!app.isPackaged) return undefined;

  try {
    const config = JSON.parse(readFileSync(path.join(process.resourcesPath, "desktop-config.json"), "utf8")) as {
      sentryDsn?: unknown;
    };
    return typeof config.sentryDsn === "string" && config.sentryDsn ? config.sentryDsn : undefined;
  } catch (error) {
    console.warn("Could not read Sentry configuration; error monitoring is disabled.", error);
    return undefined;
  }
}
