// Page scripts of the game_use abilities on trial; see docs/runtime.md#abilities-on-trial.

/**
 * Runs before the game's own code, in every frame. Gives the page a clock that
 * can stand still: animation frames, timers, `performance.now()`, `Date`,
 * event times, page audio and CSS animations all stop and go on from the same
 * point. Workers, media elements and the network keep running.
 */
export const CLOCK_SCRIPT = `(() => {
  if (globalThis.__manfredClock) return;
  const NativeDate = Date;
  const realNow = performance.now.bind(performance), realDate = NativeDate.now.bind(NativeDate);
  const realFrame = window.requestAnimationFrame.bind(window), realTimeout = window.setTimeout.bind(window);
  const clearReal = window.clearTimeout.bind(window), cancelReal = window.cancelAnimationFrame.bind(window);
  const epoch = realDate() - realNow();
  let behind = 0, stoppedAt = null, frames = 0, nextId = 1e6;
  const now = () => (stoppedAt === null ? realNow() : stoppedAt) - behind;
  const dateNow = () => Math.round(epoch + now());

  performance.now = now;
  const GameDate = new Proxy(NativeDate, {
    construct: (target, args, self) => Reflect.construct(target, args.length ? args : [dateNow()], self),
    apply: () => new NativeDate(dateNow()).toString(),
    get: (target, name) => name === "now" ? dateNow : Reflect.get(target, name),
  });
  NativeDate.prototype.constructor = GameDate;
  globalThis.Date = GameDate;
  const eventTime = Object.getOwnPropertyDescriptor(Event.prototype, "timeStamp");
  if (eventTime && eventTime.get && eventTime.configurable) {
    Object.defineProperty(Event.prototype, "timeStamp", { ...eventTime, get() { return eventTime.get.call(this) - behind; } });
  }

  const held = new Map();
  const askFrame = (id) => realFrame(() => {
    if (stoppedAt !== null || !held.has(id)) return;
    const callback = held.get(id);
    held.delete(id);
    frames += 1;
    callback(now());
  });
  window.requestAnimationFrame = (callback) => {
    const id = nextId++;
    held.set(id, callback);
    if (stoppedAt === null) askFrame(id);
    return id;
  };
  window.cancelAnimationFrame = (id) => { if (!held.delete(id)) cancelReal(id); };

  const timers = new Map();
  const arm = (id, timer, delay) => {
    timer.left = delay;
    if (stoppedAt !== null) return;
    timer.due = now() + delay;
    timer.real = realTimeout(() => {
      if (timer.repeat) arm(id, timer, timer.delay);
      else timers.delete(id);
      timer.callback.apply(window, timer.args);
    }, delay);
  };
  const start = (repeat) => (callback, delay, ...args) => {
    const run = typeof callback === "function" ? callback : () => (0, eval)(String(callback));
    const id = nextId++, wait = Math.max(0, Number(delay) || 0);
    const timer = { callback: run, args, delay: wait, repeat };
    timers.set(id, timer);
    arm(id, timer, wait);
    return id;
  };
  const stop = (id) => {
    const timer = timers.get(id);
    if (!timer) { clearReal(id); return; }
    clearReal(timer.real);
    timers.delete(id);
  };
  window.setTimeout = start(false);
  window.setInterval = start(true);
  window.clearTimeout = window.clearInterval = stop;

  const sounds = new Set();
  for (const name of ["AudioContext", "webkitAudioContext"]) {
    const Native = window[name];
    if (Native) window[name] = class extends Native { constructor(...args) { super(...args); sounds.add(this); } };
  }
  let quiet = [], still = [];

  Object.defineProperty(globalThis, "__manfredClock", { value: {
    get frozen() { return stoppedAt !== null; },
    get frames() { return frames; },
    freeze() {
      if (stoppedAt !== null) return;
      stoppedAt = realNow();
      for (const timer of timers.values()) { clearReal(timer.real); timer.left = Math.max(0, timer.due - now()); }
      quiet = [...sounds].filter((sound) => sound.state === "running");
      for (const sound of quiet) void sound.suspend().catch(() => {});
      still = document.getAnimations().filter((animation) => animation.playState === "running");
      for (const animation of still) {
        // A pause waits for the next frame unless the time is set.
        const at = animation.currentTime;
        animation.pause();
        animation.currentTime = at;
      }
    },
    thaw() {
      if (stoppedAt === null) return;
      behind += realNow() - stoppedAt;
      stoppedAt = null;
      for (const [id, timer] of timers) arm(id, timer, timer.left);
      for (const id of held.keys()) askFrame(id);
      for (const sound of quiet) void sound.resume().catch(() => {});
      for (const animation of still) if (animation.playState === "paused") animation.play();
    },
  } });
})()`;

/** Stops or restarts one frame's clock; false when the frame has none. */
export const CLOCK_TOGGLE_SCRIPT = `(go) => {
  const clock = globalThis.__manfredClock;
  if (!clock) return false;
  if (go) clock.thaw(); else clock.freeze();
  return true;
}`;

/** Lets a game that has just loaded draw its first frames before it is frozen. */
export const FIRST_FRAMES_SCRIPT = `(async () => {
  const clock = globalThis.__manfredClock;
  const end = performance.now() + 5000;
  while (clock && clock.frames < 30 && performance.now() < end) await new Promise((resolve) => setTimeout(resolve, 50));
})()`;

/** The state \`goToMoment\` can put back, from the hook that goes with it. */
export const SAVE_MOMENT_SCRIPT = `(async () => {
  if (typeof globalThis.__OHMYGAME_STATE__ !== "function" || typeof globalThis.__OHMYGAME_RESTORE__ !== "function") return { missing: true };
  return { json: JSON.stringify(await globalThis.__OHMYGAME_STATE__()) };
})()`;

export const GO_TO_MOMENT_SCRIPT = `async (state) => {
  if (typeof globalThis.__OHMYGAME_RESTORE__ !== "function") return { missing: true };
  try { await globalThis.__OHMYGAME_RESTORE__(state); return {}; }
  catch (error) { return { error: error instanceof Error ? error.message : String(error) }; }
}`;

/**
 * Lets the game run until a condition is met, \`__manfredStop\` is called or
 * the time is up, then freezes it at once when the session freezes.
 */
export const PLAY_UNTIL_SCRIPT = `async (when, milliseconds, freeze) => {
  const read = async () => {
    const bridge = globalThis.__OHMYGAME_PLAYTEST__;
    const source = bridge && typeof bridge.snapshot === "function" ? () => bridge.snapshot() : globalThis.__OHMYGAME_STATE__;
    return typeof source === "function" ? { state: await source() } : undefined;
  };
  const at = (state, path) => path.split(".").reduce((value, key) => value === null || value === undefined ? undefined : value[key], state);
  const paths = (state) => {
    const found = [];
    const visit = (value, path, depth) => {
      if (found.length >= 60) return;
      if (value && typeof value === "object" && !Array.isArray(value) && depth < 3) for (const key of Object.keys(value)) visit(value[key], path ? path + "." + key : key, depth + 1);
      else if (path) found.push(path);
    };
    visit(state, "", 0);
    return found;
  };
  const near = (a, b) => typeof a === "number" && typeof b === "number" ? Math.abs(a - b) <= 0.01
    : Array.isArray(a) && Array.isArray(b) ? a.length === b.length && a.every((item, index) => near(item, b[index]))
    : JSON.stringify(a) === JSON.stringify(b);
  const watched = [...new Set(when.flatMap((condition) => condition.state === undefined ? [] : [condition.state]))];
  const still = new Map();
  const started = performance.now();
  const elapsed = () => Math.round(performance.now() - started);
  let stopped;
  globalThis.__manfredStop = (reason) => { stopped = reason; };
  const finish = (reason, state, condition) => {
    if (freeze) globalThis.__manfredClock?.freeze();
    delete globalThis.__manfredStop;
    return {
      stopped: reason,
      ...(condition === undefined ? {} : { condition }),
      elapsedMs: elapsed(),
      ...(watched.length ? { values: Object.fromEntries(watched.map((path) => [path, JSON.parse(JSON.stringify(at(state, path) ?? null))])) } : {}),
    };
  };
  if (watched.length) {
    const first = await read();
    if (!first) return { noState: true };
    const missing = watched.find((path) => at(first.state, path) === undefined);
    if (missing !== undefined) return { missing, available: paths(first.state) };
  }
  for (;;) {
    const state = watched.length ? (await read())?.state : undefined;
    const met = (condition, index) => {
      if (condition.text !== undefined) return (document.body?.innerText ?? "").includes(condition.text);
      const value = at(state, condition.state);
      if (condition.equals !== undefined) return value === condition.equals;
      if (condition.not !== undefined) return value !== condition.not;
      if (condition.above !== undefined) return value > condition.above;
      if (condition.below !== undefined) return value < condition.below;
      const before = still.get(index);
      if (!before || !near(before.value, value)) { still.set(index, { value: JSON.parse(JSON.stringify(value ?? null)), since: performance.now() }); return false; }
      return performance.now() - before.since >= condition.stillFor;
    };
    const condition = when.findIndex(met);
    if (stopped) return finish(stopped, state);
    if (condition >= 0) return finish("condition", state, condition);
    if (elapsed() >= milliseconds) return finish("time", state);
    await new Promise((resolve) => setTimeout(resolve, 33));
  }
}`;
