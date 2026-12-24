// How game_use's abilities on trial are doing, from every recorded playtest: bun run playtest:trials
// It only advises. Keeping or removing one is a person's decision; see docs/runtime.md#abilities-on-trial.
import { homedir } from "node:os";
import path from "node:path";
import { PLAYTEST_TRIALS_FILE, readTrialRecords, TRIAL_BAR, trialStandings } from "../src/daemon/playtest-trials.js";

const root = path.resolve(import.meta.dirname, "..");
const appData = process.platform === "darwin" ? path.join(homedir(), "Library", "Application Support")
  : process.platform === "win32" ? process.env.APPDATA ?? path.join(homedir(), "AppData", "Roaming")
  : process.env.XDG_CONFIG_HOME ?? path.join(homedir(), ".config");
const folders = process.env.OHMYGAME_DATA_DIR ? [process.env.OHMYGAME_DATA_DIR] : [path.join(appData, "ohmygame", "data"), path.join(root, ".data")];
const records = (await Promise.all(folders.map((folder) => readTrialRecords(path.join(folder, PLAYTEST_TRIALS_FILE))))).flat();

console.log(`Ready to keep: helped in ${TRIAL_BAR.useful * 100}% of at least ${TRIAL_BAR.playtests} judged playtests, across ${TRIAL_BAR.games} games.\n`);
for (const item of trialStandings(records)) {
  console.log(`${item.trial}: ${item.status}`);
  if (item.status === "unused") continue;
  console.log(`  ${item.playtests} playtests, helped in ${item.useful} of ${item.judged} judged, ${item.games} games, ${item.failures} failed calls`);
  for (const { useful, why } of item.reasons.slice(-5)) console.log(`  ${useful ? "+" : "-"} ${why}`);
}
