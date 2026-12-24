// Checks game_use's abilities on trial in a real hidden game window: bun run test:playtest-trials
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { build } from "esbuild";

const root = path.resolve(import.meta.dirname, "..");
const directory = await mkdtemp(path.join(tmpdir(), "ohmygame-playtest-trials-"));
const environment = { ...process.env };
delete environment.ELECTRON_RUN_AS_NODE;
try {
  const driver = path.join(directory, "driver.cjs");
  await build({ entryPoints: [path.join(root, "src/desktop/playtest-driver.ts")], outfile: driver, bundle: true, platform: "node", format: "cjs", external: ["electron"], logLevel: "warning" });
  const child = spawn(createRequire(import.meta.url)("electron"), [path.join(import.meta.dirname, "playtest-trials-check.cjs"), directory, driver], { stdio: "inherit", env: environment });
  process.exitCode = await new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (code, signal) => resolve(code ?? (signal ? 1 : 0)));
  });
} finally {
  await rm(directory, { recursive: true, force: true });
}
