import { defineTool, type ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type, type TSchema } from "typebox";
import { Check } from "typebox/value";
import {
  ACT_TOGETHER_MAX_PLAYERS,
  ACT_TOGETHER_MAX_SAMPLE_MS,
  ACT_TOGETHER_MAX_SAMPLES,
  ACT_TOGETHER_MIN_PLAYERS,
  GAME_USE_OPERATIONS,
  MAX_CAPTURE_FRAME,
  supportsGameUseOperation,
  type GameRuntimeAdapter,
  type GameUseInputCapability,
  type GameUseObservationCapability,
  type GameUseOpenTarget,
  type GameUseOperation,
  type GameUseSnapshot,
  type PlaytestAction,
  type PlaytestCapture,
  type PlaytestPlayerActions,
  type PlaytestSnapshot,
  type PlaytestStateSample,
  type PlaytestTogetherTiming,
} from "../shared/playtest.js";
import { MENU_CHECK_DEFAULT_SECONDS, MENU_CHECK_MAX_SECONDS, type MenuPicture, type MenuReport } from "../shared/menu-check.js";
import {
  actionTrial,
  HOLD_MAX_KEYS,
  HOLD_MAX_MS,
  PLAY_UNTIL_MAX_CONDITIONS,
  PLAY_UNTIL_MAX_MS,
  PLAYTEST_TRIALS,
  type PlaytestTrial,
  type PlayUntilCondition,
} from "../shared/playtest-trials.js";
import type { PlaytestTrials } from "./playtest-trials.js";

const viewportSchema = Type.Object({
  width: Type.Integer({ minimum: 240, maximum: 4096 }),
  height: Type.Integer({ minimum: 240, maximum: 4096 }),
}, { additionalProperties: false });

export const targetSchema = Type.Union([
  Type.Object({ selector: Type.String({ minLength: 1, maxLength: 500 }) }, { additionalProperties: false }),
  Type.Object({ testId: Type.String({ minLength: 1, maxLength: 200 }) }, { additionalProperties: false }),
  Type.Object({ text: Type.String({ minLength: 1, maxLength: 300 }) }, { additionalProperties: false }),
  Type.Object({
    role: Type.String({ minLength: 1, maxLength: 100 }),
    name: Type.Optional(Type.String({ minLength: 1, maxLength: 300 })),
  }, { additionalProperties: false }),
  Type.Object({
    x: Type.Number({ minimum: 0, maximum: 8192 }),
    y: Type.Number({ minimum: 0, maximum: 8192 }),
  }, { additionalProperties: false }),
]);

export const semanticTargetSchema = Type.Union([
  Type.Object({ selector: Type.String({ minLength: 1, maxLength: 500 }) }, { additionalProperties: false }),
  Type.Object({ testId: Type.String({ minLength: 1, maxLength: 200 }) }, { additionalProperties: false }),
  Type.Object({ text: Type.String({ minLength: 1, maxLength: 300 }) }, { additionalProperties: false }),
  Type.Object({
    role: Type.String({ minLength: 1, maxLength: 100 }),
    name: Type.Optional(Type.String({ minLength: 1, maxLength: 300 })),
  }, { additionalProperties: false }),
]);

const resetBridgeAction = Type.Object({ type: Type.Literal("bridge"), method: Type.Literal("reset") }, { additionalProperties: false });
const valueBridgeAction = Type.Object({ type: Type.Literal("bridge"), method: Type.Union([Type.Literal("setSeed"), Type.Literal("step")]), value: Type.Number() }, { additionalProperties: false });

const clickAction = Type.Object({ type: Type.Literal("click"), target: targetSchema }, { additionalProperties: false });
/** A runtime without page elements clicks at a point. */
const pointClickAction = Type.Object({
  type: Type.Literal("click"),
  target: Type.Object({ x: Type.Number({ minimum: 0, maximum: 8192 }), y: Type.Number({ minimum: 0, maximum: 8192 }) }, { additionalProperties: false }),
}, { additionalProperties: false });

const inputActions = [
  clickAction,
  Type.Object({ type: Type.Literal("type"), target: semanticTargetSchema, text: Type.String({ maxLength: 10_000 }) }, { additionalProperties: false }),
  Type.Object({
    type: Type.Literal("press"),
    key: Type.String({ minLength: 1, maxLength: 40 }),
    duration: Type.Optional(Type.Integer({ minimum: 0, maximum: 5_000, description: "How long to hold the key before releasing it, in milliseconds" })),
  }, { additionalProperties: false }),
  Type.Object({ type: Type.Literal("touch"), x: Type.Number({ minimum: 0, maximum: 8192 }), y: Type.Number({ minimum: 0, maximum: 8192 }) }, { additionalProperties: false }),
  Type.Object({ type: Type.Literal("wait"), milliseconds: Type.Integer({ minimum: 0, maximum: 5_000 }) }, { additionalProperties: false }),
  Type.Object({ type: Type.Literal("resize"), viewport: viewportSchema }, { additionalProperties: false }),
] as const;

const stableActionSchema = Type.Union([...inputActions, resetBridgeAction, valueBridgeAction]);

const pointSchema = Type.Object({ x: Type.Number({ minimum: 0, maximum: 8192 }), y: Type.Number({ minimum: 0, maximum: 8192 }) }, { additionalProperties: false });
const keysSchema = Type.Array(Type.String({ minLength: 1, maxLength: 40 }), { minItems: 1, maxItems: HOLD_MAX_KEYS, description: "Keys held down together, such as w and d" });
const comparedValue = Type.Union([Type.String({ maxLength: 300 }), Type.Number(), Type.Boolean()]);

/** Abilities on trial, for the agent on the web runtime only: plugins can't come to rely on them. */
const trialActions = [
  Type.Object({
    type: Type.Literal("hold"),
    keys: Type.Optional(keysSchema),
    drag: Type.Optional(Type.Object({ from: pointSchema, to: pointSchema }, { additionalProperties: false, description: "Drags the mouse with the left button down, over the same time" })),
    milliseconds: Type.Integer({ minimum: 0, maximum: HOLD_MAX_MS }),
  }, { additionalProperties: false, description: "On trial: hold several keys at once, drag the mouse, or both" }),
  Type.Object({ type: Type.Literal("saveMoment"), name: Type.String({ pattern: "^[a-z0-9][a-z0-9-]{0,39}$" }) }, { additionalProperties: false, description: "On trial: keep the game's state in the project under this name, for later playtests too" }),
  Type.Object({ type: Type.Literal("goToMoment"), name: Type.String({ pattern: "^(note:[0-9a-z-]{1,40}|[a-z0-9][a-z0-9-]{0,39})$" }) }, { additionalProperties: false, description: "On trial: put the game back in a saved state, or in a playtest note's as note:<id>" }),
  Type.Object({
    type: Type.Literal("playUntil"),
    milliseconds: Type.Integer({ minimum: 0, maximum: PLAY_UNTIL_MAX_MS, description: "The longest to wait" }),
    when: Type.Optional(Type.Array(Type.Object({
      text: Type.Optional(Type.String({ minLength: 1, maxLength: 300, description: "This text is on the page" })),
      state: Type.Optional(Type.String({ minLength: 1, maxLength: 200, description: "A path into the game's state, such as player.pos.1; add exactly one of equals, not, above, below and stillFor" })),
      equals: Type.Optional(comparedValue),
      not: Type.Optional(comparedValue),
      above: Type.Optional(Type.Number()),
      below: Type.Optional(Type.Number()),
      stillFor: Type.Optional(Type.Integer({ minimum: 100, maximum: PLAY_UNTIL_MAX_MS, description: "The value hasn't changed for this many milliseconds, such as a stuck player's position" })),
    }, { additionalProperties: false }), { minItems: 1, maxItems: PLAY_UNTIL_MAX_CONDITIONS, description: "Stops at the first of these; it always stops at a new console error" })),
    keys: Type.Optional(keysSchema),
  }, { additionalProperties: false, description: "On trial: let the game run, holding keys if given, until something happens" }),
] as const;

const actionSchema = Type.Union([...inputActions, resetBridgeAction, valueBridgeAction, ...trialActions]);

const verdictsSchema = Type.Array(Type.Object({
  trial: Type.Union(PLAYTEST_TRIALS.map((trial) => Type.Literal(trial)) as [ReturnType<typeof Type.Literal<PlaytestTrial>>]),
  useful: Type.Boolean({ description: "Whether it got you something the ordinary actions would not have, or got it in fewer calls" }),
  why: Type.String({ minLength: 1, maxLength: 500, description: "What it did or didn't do for this playtest, in a sentence" }),
}, { additionalProperties: false }), { minItems: 1, maxItems: PLAYTEST_TRIALS.length, description: "For close: whether each ability on trial that this session used helped. Say so when it didn't" });

/** Every operation but captureFrame, which only a plugin's runtime has: the web runtime's tool as before. */
const WEB_OPERATIONS = GAME_USE_OPERATIONS.filter((operation) => operation !== "captureFrame");

/** The tool's input as the code reads it: every field any runtime's schema has. */
const fullParameters = Type.Object({
  operation: Type.Union(GAME_USE_OPERATIONS.map((operation) => Type.Literal(operation)) as [ReturnType<typeof Type.Literal<GameUseOperation>>]),
  path: Type.Optional(Type.String()),
  viewport: Type.Optional(viewportSchema),
  sessionId: Type.Optional(Type.String()),
  actions: Type.Optional(Type.Array(actionSchema)),
  players: Type.Optional(Type.Array(Type.Object({ sessionId: Type.String(), actions: Type.Array(actionSchema) }))),
  samples: Type.Optional(Type.Array(Type.Integer())),
  frame: Type.Optional(Type.Integer()),
  freeze: Type.Optional(Type.Boolean()),
  seconds: Type.Optional(Type.Integer()),
  verdicts: Type.Optional(verdictsSchema),
});
type GameUseToolInput = typeof fullParameters;

const parameters = gameUseParameters(actionSchema, WEB_OPERATIONS, { path: true, trials: true });

/** What an outside agent's catalog lists: every operation any runtime has, checked again when called. */
const catalogParameters = gameUseParameters(actionSchema, GAME_USE_OPERATIONS, { path: true, frame: MAX_CAPTURE_FRAME, trials: true });

function gameUseParameters(
  action: TSchema,
  operations: readonly GameUseOperation[],
  { path, frame, trials }: { path?: boolean; frame?: number; trials?: boolean } = {},
): GameUseToolInput {
  return Type.Object({
    operation: Type.Union(operations.map((operation) => Type.Literal(operation))),
    ...(path ? { path: Type.Optional(Type.String({ maxLength: 1_000, description: "Path, query, or hash within a web game target; used only by open" })) } : {}),
    viewport: Type.Optional(viewportSchema),
    sessionId: Type.Optional(Type.String({ minLength: 1, maxLength: 100, description: "Session returned by open; required for every operation but open and actTogether" })),
    ...(operations.includes("act") ? { actions: Type.Optional(Type.Array(action, { minItems: 1, maxItems: 20, description: "Actions to run; required for act" })) } : {}),
    ...(operations.includes("actTogether") ? {
      players: Type.Optional(Type.Array(Type.Object({
        sessionId: Type.String({ minLength: 1, maxLength: 100 }),
        actions: Type.Array(action, { minItems: 1, maxItems: 20 }),
      }, { additionalProperties: false }), {
        minItems: ACT_TOGETHER_MIN_PLAYERS,
        maxItems: ACT_TOGETHER_MAX_PLAYERS,
        description: "One entry per player, each its own open session; their actions all start at once. Required for actTogether",
      })),
      samples: Type.Optional(Type.Array(Type.Integer({ minimum: 0, maximum: ACT_TOGETHER_MAX_SAMPLE_MS }), {
        maxItems: ACT_TOGETHER_MAX_SAMPLES,
        description: "For actTogether: increasing milliseconds after the start at which to read every session's game state from __OHMYGAME_PLAYTEST__.snapshot(), while the players act",
      })),
    } : {}),
    ...(frame ? { frame: Type.Optional(Type.Integer({ minimum: 1, maximum: frame, description: "The frame captureFrame runs the game to from its start; required for captureFrame" })) } : {}),
    ...(trials ? {
      freeze: Type.Optional(Type.Boolean({ description: "On trial, for open: the game stands still between your calls and runs only while an act does, so nothing happens while you think" })),
      seconds: Type.Optional(Type.Integer({ minimum: 10, maximum: MENU_CHECK_MAX_SECONDS, description: `For checkMenus: the longest it presses, ${MENU_CHECK_DEFAULT_SECONDS} if left out` })),
      verdicts: Type.Optional(verdictsSchema),
    } : {}),
  }, { additionalProperties: false }) as unknown as GameUseToolInput;
}

/**
 * The tool's input for a plugin's runtime: only the operations and input it
 * declares, clicks at a point, and no bridge.
 */
function pluginParameters(driver: GameRuntimeAdapter, maxFrame: number | undefined) {
  const operations = GAME_USE_OPERATIONS.filter((operation) => supportsGameUseOperation(driver.capabilities, operation));
  const input = driver.capabilities.input;
  const actions = [
    ...(input.includes("pointer") ? [pointClickAction] : []),
    ...inputActions.slice(2).filter((action) => {
      const type = (action.properties.type as { const?: string }).const;
      return type === "wait" || (type === "press" && input.includes("keyboard")) || (type === "touch" && input.includes("touch")) || (type === "resize" && input.includes("resize"));
    }),
  ];
  return gameUseParameters(Type.Union(actions), operations, { frame: operations.includes("captureFrame") ? maxFrame ?? 1 : undefined });
}

export function createGameUseTool(
  driver: GameRuntimeAdapter,
  resolveOpenTarget: (signal?: AbortSignal) => Promise<GameUseOpenTarget>,
  {
    catalog = false,
    maxFrame,
    trials,
  }: {
    /** List every operation any runtime has, as an outside agent's catalog does. */
    catalog?: boolean;
    /** The highest frame a plugin's captureFrame takes. */
    maxFrame?: number;
    /** Records how abilities on trial do, and keeps the moments they save. */
    trials?: PlaytestTrials;
  } = {},
): ToolDefinition<GameUseToolInput> {
  const plugin = driver.capabilities.runtime === "plugin";
  const frames = plugin && supportsGameUseOperation(driver.capabilities, "captureFrame");
  /** Sessions already asked once whether the abilities they used helped. */
  const asked = new Set<string>();
  /** Runs a request that uses abilities on trial, and records them and how they failed. */
  const onTrial = async <Result>(used: { session?: string; trials: PlaytestTrial[] }[], run: () => Promise<Result>): Promise<Result> => {
    const entries = (session?: string) => used.flatMap((use) => {
      const id = use.session ?? session;
      return id ? [...new Set(use.trials)].map((trial) => ({ session: id, trial })) : [];
    });
    try {
      const result = await run();
      await trials?.record(entries(openedSession(result)).map((entry) => ({ ...entry, event: "used" })));
      return result;
    } catch (cause) {
      const why = cause instanceof Error ? cause.message : String(cause);
      if (!signalled(cause)) await trials?.record(entries("not opened").map((entry) => ({ ...entry, event: "failed", why })));
      throw cause;
    }
  };
  return defineTool<GameUseToolInput, unknown>({
    name: "game_use",
    label: "Game Use",
    description: plugin
      ? `Use the current game, which its engine's plugin runs outside Manfred: open a session${frames ? ", capture a frame of a fresh run" : ""}${supportsGameUseOperation(driver.capabilities, "capture") ? ", capture the current frame" : ""}${supportsGameUseOperation(driver.capabilities, "act") ? ", send input" : ""}, and close the session when finished. Reuse the returned sessionId.`
      : "Use the current game runtime as a player: open and control the game, inspect interactive elements and canvas state, capture screenshots, review console and network failures, and call an optional deterministic game bridge. Open and act return a fresh state snapshot. Reuse the returned sessionId and close the session when finished.",
    promptSnippet: plugin
      ? "Use the current game through its engine's plugin, including screenshots"
      : "Use the current game with real player input, runtime inspection, and screenshots",
    promptGuidelines: plugin
      ? [
          "Use game_use to see the game after changing it; a successful build alone is not a playtest",
          ...(frames ? ["captureFrame runs the game again from its start and captures that frame; it does not show what an open session shows now, and two runs may differ. Pick a frame after the game has loaded, and try a later one if the capture is blank or still loading"] : []),
          "Close game sessions when finished",
        ]
      : [
          "Use game_use for game runtime or visual verification; a successful build alone is not a playtest",
          "Batch adjacent input and wait steps into one act call; open and act already return fresh state, so inspect only when a separate refresh is needed",
          "For a multiplayer game, open one session per player: each is a separate browser and so a separate guest. Use actTogether to give several players input at the same time, such as moving toward each other, and samples to compare every player's game state while they move; act moves one player while the others wait",
          "Capture screenshots for Canvas or WebGL verification and close playtest sessions when finished",
          "Some of game_use is on trial: freeze on open, and the actions hold, saveMoment, goToMoment and playUntil. Use one where it fits, not to try it out. freeze suits a game that goes on while you think, but not multiplayer or a recording; playUntil saves looking again and again. When you close a session that used any, give a verdict for each, and say so plainly when one didn't help: they are kept or removed on that record",
          "checkMenus is on trial too. It loads the game as a new player's, presses every button it finds, and tries phone sizes, the keyboard, double presses and whether settings stay; it reports each screen, where buttons lead, and problems, with small pictures of the screens. Use it when asked to test menus, buttons or settings, instead of pressing them one by one. Look into problems with sure: false before calling them bugs, and judge from the pictures what it can't: labels, which button stands out, and whether the menu suits the game. Buttons in notPressed are yours to weigh; it reads only real page elements, not menus drawn in a canvas",
          "Record video only when the person asks for a clip or a video of the game: recordStart, then act, then recordStop. A recording lasts at most 60 seconds, goes to the Library, and is not something you can watch, so use screenshots for your own verification",
        ],
    parameters: catalog ? catalogParameters : plugin ? pluginParameters(driver, maxFrame) : parameters,
    executionMode: "sequential",
    execute: async (_toolCallId, input, signal) => {
      if (!driver.available) throw new Error("Game use is not available in this environment");
      if (!supportsGameUseOperation(driver.capabilities, input.operation)) {
        // Say what's missing, as when a runtime that supports recording has no video.
        if (input.operation === "recordStart" || input.operation === "recordStop") requireCapability(driver, "video", "observation");
        if (input.operation === "capture" || input.operation === "captureFrame") requireCapability(driver, "screenshot", "observation");
        throw new Error(`This project's game runtime does not support ${input.operation}`);
      }
      if (input.operation === "open") {
        const target = await resolveOpenTarget(signal);
        signal?.throwIfAborted();
        if (target.runtime !== driver.capabilities.runtime) {
          throw new Error(`Game target runtime ${target.runtime} does not match adapter runtime ${driver.capabilities.runtime}`);
        }
        const resolvedTarget = input.path
          ? withOpenPath(target, input.path)
          : target;
        const freeze = !plugin && input.freeze === true;
        const result = await onTrial(freeze ? [{ trials: ["freeze"] }] : [], () => driver.request({
          operation: "open",
          target: resolvedTarget,
          ...(freeze ? { freeze } : {}),
          // A plugin's game runs at its own size unless asked for another.
          ...(input.viewport ? { viewport: input.viewport } : plugin ? {} : { viewport: { width: 1280, height: 720 } }),
        }, signal));
        if (result.operation !== "open") throw new Error("Unexpected game use response");
        return snapshotResult(result.snapshot);
      }
      if (input.operation === "capture") {
        requireCapability(driver, "screenshot", "observation");
        const result = await driver.request({ operation: "capture", sessionId: requiredSessionId(input.operation, input.sessionId) }, signal);
        if (result.operation !== "capture") throw new Error("Unexpected game use response");
        return captureResult(result.capture);
      }
      if (input.operation === "captureFrame") {
        if (input.frame === undefined) throw new Error("frame is required for captureFrame");
        const result = await driver.request({ operation: "captureFrame", sessionId: requiredSessionId(input.operation, input.sessionId), frame: input.frame }, signal);
        if (result.operation !== "captureFrame") throw new Error("Unexpected game use response");
        return captureResult(result.capture);
      }
      if (input.operation === "recordStart") {
        requireCapability(driver, "video", "observation");
        const result = await driver.request({ operation: "recordStart", sessionId: requiredSessionId(input.operation, input.sessionId) }, signal);
        if (result.operation !== "recordStart") throw new Error("Unexpected game use response");
        return { content: [{ type: "text", text: JSON.stringify(result) }], details: undefined };
      }
      if (input.operation === "recordStop") {
        requireCapability(driver, "video", "observation");
        const result = await driver.request({ operation: "recordStop", sessionId: requiredSessionId(input.operation, input.sessionId) }, signal);
        if (result.operation !== "recordStop") throw new Error("Unexpected game use response");
        return { content: [{ type: "text", text: `Saved the recording to the Library: ${JSON.stringify(result.recording)}` }], details: undefined };
      }
      if (input.operation === "close") {
        const sessionId = requiredSessionId(input.operation, input.sessionId);
        const standings = trials ? await trials.judge(sessionId, input.verdicts ?? []) : [];
        const unjudged = await trials?.unjudged(sessionId) ?? [];
        if (unjudged.length && !asked.has(sessionId)) {
          // Once: a session must still close when the agent has nothing to say.
          asked.add(sessionId);
          throw new Error(`Not closed yet: this session used abilities on trial. Call close again with verdicts for ${unjudged.join(", ")}`);
        }
        await driver.request({ operation: "close", sessionId }, signal);
        const record = standings.map((item) => `${item.trial} helped in ${item.useful} of ${item.judged} playtests (${item.status})`).join("; ");
        return { content: [{ type: "text", text: `Closed game session ${sessionId}${record ? `. On trial: ${record}` : ""}` }], details: undefined };
      }
      if (input.operation === "actTogether") {
        const players = requiredPlayers(input.players).map((player) => ({ sessionId: player.sessionId, actions: supportedActions(driver, requiredActions(player.actions)) }));
        const result = await onTrial(players.map((player) => ({ session: player.sessionId, trials: usedTrials(player.actions) })), async () => driver.request({
          operation: "actTogether",
          players: await Promise.all(players.map(async (player) => ({ ...player, actions: await withMoments(player.actions, trials) }))),
          ...(input.samples?.length ? { samples: input.samples } : {}),
        }, signal));
        if (result.operation !== "actTogether") throw new Error("Unexpected game use response");
        await keepMoments(result.snapshots, trials);
        return playersResult(result.snapshots, result.timing, result.samples);
      }
      const sessionId = requiredSessionId(input.operation, input.sessionId);
      if (input.operation === "checkMenus") {
        const seconds = input.seconds ?? MENU_CHECK_DEFAULT_SECONDS;
        const result = await onTrial([{ session: sessionId, trials: ["menus"] }], () => driver.request({ operation: "checkMenus", sessionId, seconds }, signal));
        if (result.operation !== "checkMenus") throw new Error("Unexpected game use response");
        return menusResult(result.report, result.pictures);
      }
      const actions = input.operation === "inspect" ? [] : supportedActions(driver, requiredActions(input.actions));
      const result = input.operation === "inspect"
        ? await driver.request({ operation: "inspect", sessionId }, signal)
        : await onTrial([{ session: sessionId, trials: usedTrials(actions) }], async () => driver.request({ operation: "act", sessionId, actions: await withMoments(actions, trials) }, signal));
      if (result.operation !== "inspect" && result.operation !== "act") throw new Error("Unexpected game use response");
      await keepMoments([result.snapshot], trials);
      return snapshotResult(result.snapshot);
    },
  });
}

function openedSession(result: unknown): string | undefined {
  const opened = result as { operation?: string; snapshot?: GameUseSnapshot };
  return opened.operation === "open" ? opened.snapshot?.sessionId : undefined;
}

/** The agent's turn was stopped, which says nothing about what it was using. */
function signalled(cause: unknown): boolean {
  return cause instanceof Error && cause.name === "AbortError";
}

function usedTrials(actions: PlaytestAction[]): PlaytestTrial[] {
  return actions.flatMap((action) => actionTrial(action.type) ?? []);
}

/** Fills in the states of moments saved before this call; the session knows its own. */
async function withMoments(actions: PlaytestAction[], trials?: PlaytestTrials): Promise<PlaytestAction[]> {
  return Promise.all(actions.map(async (action) => {
    if (action.type !== "goToMoment") return action;
    const state = await trials?.moment(action.name);
    return { type: action.type, name: action.name, ...(state === undefined ? {} : { state }) };
  }));
}

async function keepMoments(snapshots: GameUseSnapshot[], trials?: PlaytestTrials): Promise<void> {
  for (const snapshot of snapshots) {
    if (!isPlaytestSnapshot(snapshot)) continue;
    for (const { name, state } of snapshot.trials?.savedMoments ?? []) await trials?.saveMoment(name, state);
  }
}

function captureResult(capture: PlaytestCapture) {
  return {
    content: [
      { type: "text" as const, text: JSON.stringify({
        sessionId: capture.sessionId,
        width: capture.width,
        height: capture.height,
        ...(capture.source ? { source: capture.source, frame: capture.frame } : {}),
        ...(capture.sourceWidth ? { sourceWidth: capture.sourceWidth, sourceHeight: capture.sourceHeight } : {}),
        ...(capture.notes ? { notes: capture.notes } : {}),
        analysis: capture.analysis,
      }) },
      { type: "image" as const, data: capture.data, mimeType: capture.mediaType },
    ],
    details: { playtestCapture: { ...capture, data: undefined } },
  };
}

function menusResult(report: MenuReport, pictures: MenuPicture[]) {
  return {
    content: [
      { type: "text" as const, text: JSON.stringify(report) },
      ...pictures.flatMap((picture) => [
        { type: "text" as const, text: `Screen ${picture.screen}` },
        { type: "image" as const, data: picture.data, mimeType: picture.mediaType },
      ]),
    ],
    details: { menuCheck: report },
  };
}

function requiredSessionId(operation: string, sessionId?: string): string {
  if (!sessionId) throw new Error(`sessionId is required for ${operation}`);
  return sessionId;
}

function requiredPlayers(players?: PlaytestPlayerActions[]): PlaytestPlayerActions[] {
  if (!players || players.length < ACT_TOGETHER_MIN_PLAYERS || players.length > ACT_TOGETHER_MAX_PLAYERS) {
    throw new Error(`players are required for actTogether: ${ACT_TOGETHER_MIN_PLAYERS} to ${ACT_TOGETHER_MAX_PLAYERS} open sessions`);
  }
  return players;
}

function requiredActions(actions?: PlaytestAction[]): PlaytestAction[] {
  if (!actions?.length) throw new Error("actions are required for act");
  return actions;
}

export function previewUrl(baseValue: string, relativeValue?: string): string {
  const base = new URL(baseValue);
  const resolved = relativeValue ? new URL(relativeValue, base) : base;
  if (resolved.origin !== base.origin) throw new Error("Playtest path must stay inside the current project preview");
  return resolved.href;
}

function withOpenPath(target: GameUseOpenTarget, path: string): GameUseOpenTarget {
  if (target.runtime !== "web") throw new Error("path is only supported by the web game runtime");
  return { ...target, url: previewUrl(target.url, path) };
}

const actionsSchema = Type.Array(stableActionSchema, { minItems: 1, maxItems: 20 });

/** Actions from outside the tool, such as a plugin's: checked like the agent's, without those on trial, and against what the runtime takes. */
export function checkedActions(driver: GameRuntimeAdapter, actions: unknown): PlaytestAction[] {
  if (!Check(actionsSchema, actions)) throw new Error("act takes 1 to 20 actions of the kinds game_use takes");
  return supportedActions(driver, actions as PlaytestAction[]);
}

function supportedActions(driver: GameRuntimeAdapter, actions: PlaytestAction[]): PlaytestAction[] {
  for (const action of actions) {
    const required = actionCapabilities(action);
    const missingInput = required.input.filter((capability) => !driver.capabilities.input.includes(capability));
    if (missingInput.length > 0) throw new Error(`Game runtime does not support ${missingInput.join(" and ")} input for ${action.type}`);
    const missingObservation = required.observation.filter((capability) => !driver.capabilities.observation.includes(capability));
    if (missingObservation.length > 0) throw new Error(`Game runtime does not support ${missingObservation.join(" and ")} observation for ${action.type}`);
    if (actionTrial(action.type) && driver.capabilities.runtime !== "web") throw new Error(`Game runtime does not support ${action.type}`);
    if (action.type === "playUntil") for (const condition of action.when ?? []) checkedCondition(condition);
  }
  return actions;
}

function checkedCondition(condition: PlayUntilCondition): void {
  const tests = [condition.equals, condition.not, condition.above, condition.below, condition.stillFor].filter((test) => test !== undefined).length;
  if (condition.text !== undefined ? condition.state !== undefined || tests > 0 : condition.state === undefined || tests !== 1) {
    throw new Error("Each playUntil condition is either text, or state with exactly one of equals, not, above, below and stillFor");
  }
}

function actionCapabilities(action: PlaytestAction): { input: GameUseInputCapability[]; observation: GameUseObservationCapability[] } {
  switch (action.type) {
    case "click": return { input: ["pointer"], observation: "x" in action.target ? [] : ["dom"] };
    case "type": return { input: ["text"], observation: ["dom"] };
    case "press": return { input: ["keyboard"], observation: [] };
    case "touch": return { input: ["touch"], observation: [] };
    case "resize": return { input: ["resize"], observation: [] };
    case "wait":
    case "bridge":
    case "saveMoment":
    case "goToMoment": return { input: [], observation: [] };
    case "playUntil": return { input: action.keys?.length ? ["keyboard"] : [], observation: [] };
    case "hold": return { input: [...(action.keys?.length ? ["keyboard" as const] : []), ...(action.drag ? ["pointer" as const] : [])], observation: [] };
  }
}

function requireCapability(
  driver: GameRuntimeAdapter,
  capability: GameUseInputCapability | GameUseObservationCapability,
  kind: "input" | "observation",
): void {
  const available: readonly string[] = kind === "input" ? driver.capabilities.input : driver.capabilities.observation;
  if (!available.includes(capability)) throw new Error(`Game runtime does not support ${capability} ${kind}`);
}

function snapshotResult(snapshot: GameUseSnapshot) {
  const compact = compactSnapshot(snapshot);
  return {
    // Stays in the model's context and is resent with every later request, so no indentation.
    content: [{ type: "text" as const, text: JSON.stringify(compact) }],
    details: { playtest: webTrials(snapshot) },
  };
}

function playersResult(snapshots: GameUseSnapshot[], timing: PlaytestTogetherTiming, samples?: PlaytestStateSample[]) {
  const compact = {
    timing,
    players: snapshots.map(compactSnapshot),
    ...(samples ? { samples: samples.map((sample) => ({ ...sample, states: boundedJson(sample.states, 20_000) })) } : {}),
  };
  return {
    content: [{ type: "text" as const, text: JSON.stringify(compact) }],
    details: { playtests: snapshots.map(webTrials), timing, ...(samples ? { samples } : {}) },
  };
}

function compactSnapshot(snapshot: GameUseSnapshot) {
  const webSnapshot = isPlaytestSnapshot(snapshot) ? snapshot : undefined;
  return {
    ...webTrials(snapshot),
    ...(webSnapshot ? { elements: webSnapshot.elements.slice(0, 80) } : {}),
    ...(webSnapshot ? { logs: webSnapshot.logs.slice(-30).map((log) => ({ ...log, message: log.message.slice(0, 1_000) })) } : {}),
    ...(webSnapshot ? { failedRequests: webSnapshot.failedRequests.slice(-30) } : {}),
    ...(snapshot.gameState === undefined ? {} : { gameState: boundedJson(snapshot.gameState, 20_000) }),
  };
}

/** The snapshot with saved moments by name only: their states are in the project. */
function webTrials(snapshot: GameUseSnapshot): GameUseSnapshot {
  if (!isPlaytestSnapshot(snapshot) || !snapshot.trials?.savedMoments) return snapshot;
  const { savedMoments, ...rest } = snapshot.trials;
  return { ...snapshot, trials: { ...rest, savedMoments: savedMoments.map(({ name }) => name) } } as unknown as GameUseSnapshot;
}

function isPlaytestSnapshot(snapshot: GameUseSnapshot): snapshot is PlaytestSnapshot {
  return "url" in snapshot && "elements" in snapshot && "logs" in snapshot && "failedRequests" in snapshot;
}

function boundedJson(value: unknown, limit: number): unknown {
  const serialized = JSON.stringify(value);
  if (serialized === undefined || serialized.length <= limit) return value;
  return { truncated: true, preview: serialized.slice(0, limit) };
}
