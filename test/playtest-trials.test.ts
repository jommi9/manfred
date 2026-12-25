import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { checkedActions, createGameUseTool } from "../src/daemon/playtest-tools.js";
import { PLAYTEST_TRIALS_FILE, PlaytestTrials, readTrialRecords, trialStandings, type PlaytestTrialRecord } from "../src/daemon/playtest-trials.js";
import { WEB_GAME_USE_CAPABILITIES, type GameRuntimeAdapter, type PlaytestRequest, type PlaytestSnapshot } from "../src/shared/playtest.js";

let data: string, workspacePath: string;
beforeEach(async () => {
  data = await mkdtemp(path.join(tmpdir(), "trials-data-"));
  workspacePath = await mkdtemp(path.join(tmpdir(), "trials-game-"));
});
afterEach(async () => { await Promise.all([data, workspacePath].map((folder) => rm(folder, { recursive: true, force: true }))); });

const snapshot: PlaytestSnapshot = {
  sessionId: "s1", runtime: "web", capabilities: WEB_GAME_USE_CAPABILITIES, url: "http://127.0.0.1:1/", title: "", readyState: "complete",
  viewport: { width: 1, height: 1 }, elements: [], canvases: [], logs: [], failedRequests: [],
};

function game() {
  const requests: PlaytestRequest[] = [];
  let failure: Error | undefined;
  const driver: GameRuntimeAdapter = {
    available: true, capabilities: WEB_GAME_USE_CAPABILITIES, close() {},
    async request(request) {
      requests.push(request);
      if (failure) throw failure;
      if (request.operation === "close") return { operation: "close" };
      const saved = request.operation === "act" ? request.actions.flatMap((action) => action.type === "saveMoment" ? [{ name: action.name, state: { secret: 7 } }] : []) : [];
      return { operation: request.operation as "act", snapshot: { ...snapshot, ...(saved.length ? { trials: { savedMoments: saved } } : {}) } };
    },
  };
  const trials = new PlaytestTrials(data, { id: "p", name: "Dragons", workspacePath });
  const tool = createGameUseTool(driver, async () => ({ runtime: "web", url: "http://127.0.0.1:1/" }), { trials });
  const call = async (input: object) => ((await tool.execute("id", input as never, undefined, undefined, {} as never)).content[0] as { text: string }).text;
  return { requests, driver, call, fail: (error?: Error) => { failure = error; } };
}
const events = async () => (await readTrialRecords(path.join(data, PLAYTEST_TRIALS_FILE))).map(({ session, trial, event }) => `${session} ${trial} ${event}`);

describe("game_use abilities on trial", () => {
  it("records what a playtest used and asks once whether it helped before closing", async () => {
    const { call, requests } = game();
    await call({ operation: "open", freeze: true });
    expect(requests[0]).toMatchObject({ operation: "open", freeze: true });
    await call({ operation: "act", sessionId: "s1", actions: [{ type: "hold", keys: ["w", "d"], milliseconds: 10 }, { type: "hold", keys: ["w"], milliseconds: 10 }] });
    await expect(call({ operation: "close", sessionId: "s1" })).rejects.toThrow("verdicts for freeze, hold");
    expect(await call({ operation: "close", sessionId: "s1", verdicts: [{ trial: "freeze", useful: true, why: "The dragon waited" }, { trial: "moments", useful: true, why: "Not used" }] }))
      .toBe("Closed game session s1. On trial: freeze helped in 1 of 1 playtests (testing)");
    expect(await events()).toEqual(["s1 freeze used", "s1 hold used", "s1 freeze judged"]);
  });

  it("closes a session that used none without asking, and records nothing", async () => {
    const { call } = game();
    await call({ operation: "open" });
    await call({ operation: "act", sessionId: "s1", actions: [{ type: "press", key: "w" }] });
    expect(await call({ operation: "close", sessionId: "s1" })).toBe("Closed game session s1");
    expect(await events()).toEqual([]);
  });

  it("records a menu check, and gives the agent its report and pictures", async () => {
    const { driver, call, requests } = game();
    const request = driver.request.bind(driver);
    driver.request = async (input) => {
      const result = await request(input);
      return input.operation === "checkMenus" ? { operation: "checkMenus", sessionId: input.sessionId, report: { screens: [], problems: [], pressed: 3, notPressed: [], seconds: 1 }, pictures: [{ screen: 1, mediaType: "image/jpeg", data: "AA==" }] } : result;
    };
    expect(JSON.parse(await call({ operation: "checkMenus", sessionId: "s1" }))).toMatchObject({ pressed: 3 });
    expect(requests[0]).toEqual({ operation: "checkMenus", sessionId: "s1", seconds: 90 });
    await expect(call({ operation: "close", sessionId: "s1" })).rejects.toThrow("verdicts for menus");
  });

  it("records how one failed, but not a turn that was stopped", async () => {
    const { call, fail } = game();
    fail(new Error("no state"));
    await expect(call({ operation: "act", sessionId: "s1", actions: [{ type: "playUntil", milliseconds: 10 }] })).rejects.toThrow("no state");
    fail(new DOMException("stopped", "AbortError") as Error);
    await expect(call({ operation: "act", sessionId: "s1", actions: [{ type: "playUntil", milliseconds: 10 }] })).rejects.toThrow("stopped");
    expect(await events()).toEqual(["s1 playUntil failed"]);
  });

  it("keeps a moment in the project for a later playtest and gives the agent only its name", async () => {
    const first = game();
    const text = await first.call({ operation: "act", sessionId: "s1", actions: [{ type: "saveMoment", name: "take-off" }] });
    expect(text).toContain("take-off");
    expect(text).not.toContain("secret");
    expect(JSON.parse(await readFile(path.join(workspacePath, ".ohmygame/local/moments/take-off.json"), "utf8")).state).toEqual({ secret: 7 });
    const later = game();
    await later.call({ operation: "act", sessionId: "s2", actions: [{ type: "goToMoment", name: "take-off" }] });
    expect(later.requests[0]).toEqual({ operation: "act", sessionId: "s2", actions: [{ type: "goToMoment", name: "take-off", state: { secret: 7 } }] });
  });

  it("refuses a playUntil condition that doesn't say one thing, and keeps trials from plugins", async () => {
    const { call, driver } = game();
    for (const when of [[{ state: "x" }], [{ state: "x", above: 1, below: 2 }], [{ text: "a", state: "x", equals: 1 }], [{ equals: 1 }]])
      await expect(call({ operation: "act", sessionId: "s1", actions: [{ type: "playUntil", milliseconds: 10, when }] })).rejects.toThrow("Each playUntil condition");
    expect(() => checkedActions(driver, [{ type: "hold", keys: ["w"], milliseconds: 10 }])).toThrow("act takes 1 to 20 actions");
  });
});

describe("the standing of an ability on trial", () => {
  const playtests = (results: boolean[], games = 2): PlaytestTrialRecord[] => results.flatMap((useful, index) => {
    const base = { at: "", session: `s${index}`, game: `g${index % games}`, trial: "freeze" as const };
    return [{ ...base, event: "used" as const }, { ...base, event: "judged" as const, useful, why: "" }];
  });
  const status = (records: PlaytestTrialRecord[]) => trialStandings(records)[0]!.status;

  it("is ready only after enough useful playtests across games", () => {
    expect(status([])).toBe("unused");
    expect(status(playtests([true, true, true, true]))).toBe("testing");
    expect(status(playtests([true, true, true, true, false]))).toBe("ready to keep");
    expect(status(playtests([true, true, true, true, true], 1))).toBe("testing");
    expect(status(playtests([true, true, true, false, false]))).toBe("testing");
    expect(status(playtests([true, false, false, false, false], 1))).toBe("consider dropping");
  });

  it("leaves out lines it can't read", async () => {
    const file = path.join(data, PLAYTEST_TRIALS_FILE);
    await writeFile(file, `{"session":"s","trial":"freeze","event":"used"}\nbroken\n{"session":"s","trial":"gone","event":"used"}\n`);
    expect(await readTrialRecords(file)).toHaveLength(1);
  });
});
