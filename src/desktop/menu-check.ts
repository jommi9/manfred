import { MENU_CHECK_MAX_PICTURES, MENU_CHECK_MAX_SCREENS, type MenuPicture, type MenuProblem, type MenuReport, type MenuScreen } from "../shared/menu-check.js";
import { MENU_SCRIPT, type MenuControl, type MenuEffects, type MenuScan } from "./menu-check-script.js";
import { abortableDelay, keyboardEvent } from "./page-input.js";

/** The page `checkMenus` presses through: one playtest window. */
export interface MenuPage {
  evaluate(script: string): Promise<unknown>;
  /** A DevTools command to the page. */
  send(method: string, parameters?: object): Promise<unknown>;
  reload(): Promise<void>;
  /** Forgets what the game saved, so every start is a new player's. */
  forget(): Promise<void>;
  /** Console errors and uncaught exceptions so far, oldest first. */
  errors(): string[];
  picture(): Promise<string>;
  /** Called often, so the window isn't closed as idle. */
  alive(): void;
}

interface Screen extends MenuScreen { scan: MenuScan; explored: boolean }
/** A press, Escape, or a screen that moves on by itself. */
interface Edge { key?: MenuControl; alone?: boolean; to: number }

const PHONES = [{ name: "phone upright", width: 390, height: 844 }, { name: "phone sideways", width: 844, height: 390 }] as const;
/** WCAG 2.2's smallest target, in CSS pixels. */
const SMALLEST_TARGET = 24;
const ALIKE_LIMIT = 10;
/** The part of the time for finding screens; the rest is for the checks that need them all. */
const EXPLORE_PART = 0.7;
/** Presses that could reach past the game: these are named, not pressed. */
const LEAVE_ALONE = /\b(delete|erase|wipe|reset|clear (all|save|data|progress)|buy|purchase|pay|checkout|subscribe|donate|sign ?(in|up|out)|log ?(in|out)|with (x|google|apple|discord|steam|twitter|facebook)|register|submit|send|post|publish|share|invite|upload|tweet|report (a|bug|player))\b/i;
/** Pressed last on a screen, since the game behind them takes longest to leave. */
const STARTS_GAME = /\b(play|start|new game|continue|resume|begin|go|launch|ride|host|join|create)\b/i;

/** Presses through a game's menus and says what is wrong with them. */
export async function checkMenus(page: MenuPage, seconds: number, signal?: AbortSignal): Promise<{ report: MenuReport; pictures: MenuPicture[] }> {
  return new MenuCheck(page, seconds, signal).run();
}

class MenuCheck {
  readonly #started = Date.now();
  readonly #screens: Screen[] = [];
  readonly #edges = new Map<number, Edge[]>();
  readonly #problems: MenuProblem[] = [];
  readonly #notPressed: MenuReport["notPressed"] = [];
  readonly #pictures: MenuPicture[] = [];
  /** Buttons that stay on their screen, such as a mute button every screen has. */
  readonly #stayed = new Set<string>();
  readonly #errorsSaid = new Set<string>();
  #errorsRead = 0;
  #pressed = 0;
  #unfinished?: string;
  /** The last press that seemed to stay, in case its screen comes late. */
  #late?: { from: Screen; control: MenuControl };
  /** The page was loaded again, so what it changes by itself has to be seen again. */
  #loaded = false;

  constructor(private readonly page: MenuPage, private readonly seconds: number, private readonly signal?: AbortSignal) {}

  async run(): Promise<{ report: MenuReport; pictures: MenuPicture[] }> {
    await this.page.send("Page.enable");
    await this.page.send("Page.setInterceptFileChooserDialog", { enabled: true });
    const { identifier } = await this.page.send("Page.addScriptToEvaluateOnNewDocument", { source: MENU_SCRIPT }) as { identifier: string };
    try {
      const first = await this.#restart();
      if (!usable(first).length) {
        throw new Error(first.frames ? "The game's buttons are inside a frame of the page, which checkMenus can't press; use screenshots and clicks"
          : "No buttons were found on the page. This game may draw its menus in its picture, which checkMenus can't read; use screenshots and clicks");
      }
      await this.#add(first, []);
      this.#errors(this.#screens[0]!, undefined, "when the game opened");
      for (let screen = this.#next(); screen && !this.#over(EXPLORE_PART); screen = this.#next()) await this.#explore(screen);
      const left = this.#screens.filter((screen) => !screen.explored).length;
      if (left) this.#unfinished ??= `Time ran out with ${left} of ${this.#screens.length} screens not tried`;
      await this.#pressTwice();
      await this.#enter();
      await this.#keeps();
      this.#ways();
    } catch (cause) {
      if (!(cause instanceof Stuck)) throw cause;
      const on = this.#late?.from ?? this.#screens.at(-1);
      this.#problem({ kind: "stopped answering", screen: on?.id ?? 1, ...(this.#late ? { controls: [this.#late.control.name] } : {}), detail: "The page stopped answering for 15 seconds, and the check ended there", sure: true });
      this.#unfinished = "The page stopped answering";
    } finally {
      await this.page.send("Emulation.clearDeviceMetricsOverride").catch(() => undefined);
      await this.page.send("Page.removeScriptToEvaluateOnNewDocument", { identifier }).catch(() => undefined);
      await this.page.send("Page.setInterceptFileChooserDialog", { enabled: false }).catch(() => undefined);
      if (!this.signal?.aborted) await this.page.forget().then(() => this.page.reload()).catch(() => undefined);
    }
    return {
      report: {
        screens: this.#screens.map(({ scan: _scan, explored: _explored, ...screen }) => screen),
        problems: this.#problems,
        pressed: this.#pressed,
        notPressed: this.#notPressed,
        ...(this.#unfinished ? { unfinished: this.#unfinished } : {}),
        seconds: Math.round((Date.now() - this.#started) / 1000),
      },
      pictures: this.#pictures,
    };
  }

  /** The next screen to try: menus before the game itself, which has no buttons. */
  #next(): Screen | undefined {
    const waiting = this.#screens.filter((screen) => !screen.explored);
    return waiting.find((screen) => screen.controls.length) ?? waiting[0];
  }

  #over(part = 1): boolean { return Date.now() - this.#started > this.seconds * 1000 * part; }

  /** What changes by itself isn't the work of a button. */
  async #idle(): Promise<void> {
    this.#loaded = false;
    await this.#call("begin");
    await this.#wait(400);
    await this.#call("idle");
  }

  async #explore(screen: Screen): Promise<void> {
    screen.explored = true;
    if (!await this.#goTo(screen)) { screen.note = "It couldn't be reached a second time, so its buttons weren't tried"; return; }
    await this.#idle();
    this.#errors(screen, undefined, "while nothing was pressed");
    const scan = await this.#scan();
    if (!same(scan, screen.scan)) {
      screen.note = "It moved on by itself before its buttons were tried";
      await this.#arrived(screen, "by itself", screen.scan, await this.#settle(scan));
      return;
    }
    screen.scan = scan;
    const controls = usable(scan);
    this.#layout(screen, scan);
    if (controls.length) await this.#phones(screen, controls);
    if (controls.length && await this.#goTo(screen)) await this.#keyboard(screen, controls);
    if (screen.id > 1 && await this.#goTo(screen)) await this.#escape(screen);
    for (const control of this.#chosen(screen, controls)) {
      if (this.#over(EXPLORE_PART)) { screen.note = "Time ran out before all its buttons were pressed"; this.#unfinished ??= "Time ran out"; return; }
      if (!await this.#goTo(screen)) { screen.note = "The check lost its way back here, so some buttons weren't pressed"; return; }
      await this.#try(screen, control);
    }
  }

  /** What to press on a screen, the game's start last; the rest is listed with why not. */
  #chosen(screen: Screen, controls: MenuControl[]): MenuControl[] {
    const skip = (names: string[], why: string) => { if (names.length) this.#notPressed.push({ screen: screen.id, controls: names, why }); };
    const names = (list: MenuControl[]) => list.map((control) => control.name);
    const fresh = controls.filter((control) => !this.#stayed.has(keyOf(control)));
    const leaving = fresh.filter((control) => control.leaves);
    const risky = fresh.filter((control) => !control.leaves && (control.kind === "button" || control.kind === "link") && LEAVE_ALONE.test(control.name));
    const other = fresh.filter((control) => control.kind === "other input");
    skip(leaving.map((control) => `${control.name} (${control.leaves})`), "Leaves the game");
    skip(names(risky), "Its name says it deletes, buys, signs in or sends something");
    skip(names(other), "A file, date or color field");
    const rest = fresh.filter((control) => ![...leaving, ...risky, ...other].includes(control));
    const groups = new Map<string, MenuControl[]>();
    for (const control of rest) groups.set(control.pattern, [...groups.get(control.pattern) ?? [], control]);
    const spared = [...groups.values()].filter((group) => group.length > ALIKE_LIMIT).flatMap((group) => group.slice(3, -1));
    skip(names(spared), "Like others on the screen, of which four were pressed");
    return rest.filter((control) => !spared.includes(control)).sort((a, b) => Number(STARTS_GAME.test(a.name)) - Number(STARTS_GAME.test(b.name)));
  }

  async #try(screen: Screen, control: MenuControl): Promise<void> {
    this.#pressed += 1;
    if (control.kind === "text") return this.#type(screen, control);
    const before = await this.#scan();
    await this.#call("begin");
    this.#late = { from: screen, control };
    if (!await this.#use(control)) return;
    let after = await this.#settle(before);
    let effects = await this.#effects();
    let to = await this.#arrived(screen, control, before, after);
    if (to) return;
    let value = await this.#value(control);
    const did = () => value !== control.value || effects.touched > 0 || effects.kinds.some((kind) => kind !== "sound");
    const wrong = this.#errors(screen, control, `when ${control.name} was pressed`);
    if (did()) {
      // Something moved, and the next screen may still be on its way.
      await this.#wait(400);
      after = await this.#settle(before);
      to = await this.#arrived(screen, control, before, after);
      if (!to) this.#stayed.add(keyOf(control));
      return;
    }
    if (control.selected || wrong) return;
    await this.#use(control);
    await this.#wait(500);
    after = await this.#settle(before);
    to = await this.#arrived(screen, control, before, after);
    if (to) return;
    effects = await this.#effects();
    value = await this.#value(control);
    this.#stayed.add(keyOf(control));
    if (did() || this.#errors(screen, control, `when ${control.name} was pressed`)) return;
    const sound = effects.kinds.includes("sound");
    this.#problem({
      kind: "nothing", screen: screen.id, controls: [control.name], sure: !sound && !after.canvas,
      detail: `Pressed twice, and nothing on the page changed${sound ? "; it only played a sound" : ""}${after.canvas ? "; the game's picture may have" : ""}`,
    });
  }

  /** Presses, drags or picks, as the control is used; false when it is gone. */
  async #use(control: MenuControl): Promise<boolean> {
    if (control.kind === "select") return await this.#call("choose", control.path, control.name) === true;
    const found = await this.#bring(control);
    if (!found) return false;
    if (control.kind !== "range") { await this.#click(found.point); return true; }
    const was = await this.#value(control);
    // Two places, as the slider may already stand at the first.
    for (const part of [0.25, 0.75]) {
      await this.#click({ x: Math.round(found.box.x + found.box.width * part), y: Math.round(found.box.y + found.box.height / 2) });
      if (await this.#value(control) !== was) break;
    }
    return true;
  }

  /** The screen a press led to, if it is another one. */
  async #arrived(from: Screen, how: MenuControl | "Escape" | "by itself", before: MenuScan, after: MenuScan): Promise<Screen | undefined> {
    if (same(before, after) || same(from.scan, after)) return undefined;
    const control = typeof how === "string" ? undefined : how;
    const name = typeof how === "string" ? how : how.name;
    let to = this.#find(after);
    if (to === from) return undefined;
    if (!to) {
      if (this.#screens.length >= MENU_CHECK_MAX_SCREENS) { this.#unfinished ??= `Stopped at ${MENU_CHECK_MAX_SCREENS} screens`; return undefined; }
      to = await this.#add(after, [...from.route, name]);
    }
    const edges = this.#edges.get(from.id)!;
    if (!edges.some((edge) => edge.to === to.id && edge.key && control && keyOf(edge.key) === keyOf(control))) edges.push({ ...(control ? { key: control } : how === "by itself" ? { alone: true } : {}), to: to.id });
    from.leadsTo[name] = to.id;
    this.#late = undefined;
    this.#errors(from, control, control ? `when ${name} was pressed` : how === "Escape" ? "when Escape was pressed" : "when it moved on by itself");
    return to;
  }

  async #add(scan: MenuScan, route: string[]): Promise<Screen> {
    const screen: Screen = { id: this.#screens.length + 1, ...(scan.heading ? { heading: scan.heading } : {}), route, controls: usable(scan).map((control) => control.name), leadsTo: {}, scan, explored: false };
    this.#screens.push(screen);
    this.#edges.set(screen.id, []);
    if (this.#pictures.length < MENU_CHECK_MAX_PICTURES) {
      // Lets it fade in first.
      await this.#wait(250);
      this.#pictures.push({ screen: screen.id, mediaType: "image/jpeg", data: await this.page.picture() });
    }
    return screen;
  }

  #find(scan: MenuScan): Screen | undefined { return this.#screens.find((screen) => same(screen.scan, scan)); }

  /** Goes to a screen by the presses that led there before, starting the game over when that fails. */
  async #goTo(target: Screen): Promise<boolean> {
    let scan = await this.#scan();
    const late = this.#late;
    this.#late = undefined;
    if (late && !same(scan, late.from.scan)) {
      const { from, control } = late;
      scan = await this.#settle(scan);
      await this.#arrived(from, control, from.scan, scan);
    }
    for (let attempt = 0; attempt < 3; attempt += 1) {
      if (attempt) scan = await this.#restart();
      let here = this.#find(scan);
      if (here === target) { if (this.#loaded) await this.#idle(); return true; }
      const steps = here && this.#route(here.id, target.id);
      if (!steps) continue;
      for (const step of steps) {
        const next = this.#screens[step.to - 1]!;
        if (step.key && !await this.#use(step.key)) break;
        if (!step.key && !step.alone) await this.#key("Escape");
        scan = await this.#settle(scan, next);
        for (let wait = 0; step.alone && wait < 30 && !same(scan, next.scan); wait += 1) { await this.#wait(300); scan = await this.#scan(); }
        here = this.#find(scan);
        if (here !== next) break;
      }
      if (here === target) { if (this.#loaded) await this.#idle(); return true; }
    }
    return false;
  }

  #route(from: number, to: number): Edge[] | undefined {
    const ways = new Map<number, Edge[]>([[from, []]]);
    for (const [id, way] of ways) {
      if (id === to) return way;
      for (const edge of this.#edges.get(id) ?? []) if (!ways.has(edge.to)) ways.set(edge.to, [...way, edge]);
    }
    return undefined;
  }

  async #restart(keep = false): Promise<MenuScan> {
    this.#late = undefined;
    if (!keep) await this.page.forget();
    await this.page.reload();
    this.#loaded = true;
    const first = this.#screens[0];
    const until = Date.now() + 20_000;
    let scan = await this.#settle(undefined, first);
    while (!usable(scan).length && !scan.frames && Date.now() < until) { await this.#wait(300); scan = await this.#settle(undefined, first); }
    // A title that fades in lists its buttons one by one.
    if (!first) { await this.#wait(700); scan = await this.#settle(scan); }
    return scan;
  }

  /** Waits until the buttons stay the same, or are those of the screen it expects. */
  async #settle(before?: MenuScan, want?: Screen): Promise<MenuScan> {
    const started = Date.now();
    let since = started;
    let last = await this.#scan();
    for (;;) {
      await this.#wait(100);
      const scan = await this.#scan();
      const now = Date.now();
      if (!same(last, scan)) since = now;
      last = scan;
      if (want && same(want.scan, scan) && now - since >= 100) return scan;
      const loading = !usable(scan).length && !(before && same(before, scan));
      if (now - since >= 300 && (!loading || now - started >= 4_000) && (!want || now - started >= 1_500)) return scan;
      if (now - started >= 8_000) return scan;
    }
  }

  #layout(screen: Screen, scan: MenuScan): void {
    const shown = scan.controls.filter((control) => !control.disabled);
    const covered = shown.filter((control) => control.coveredBy !== undefined && !control.behind);
    for (const [cover, controls] of grouped(covered, (control) => control.coveredBy!)) {
      this.#problem({ kind: "covered", screen: screen.id, controls, detail: `Something else is in front: ${cover}`, sure: false });
    }
    this.#about(screen, "cut off", shown.filter((control) => control.edge), "Partly past the edge of the window, which doesn't scroll there");
    this.#about(screen, "cut off", shown.filter((control) => control.point && control.clipped), "The text doesn't fit in the button");
  }

  async #phones(screen: Screen, controls: MenuControl[]): Promise<void> {
    for (const { name: size, width, height } of PHONES) {
      await this.page.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: true });
      await this.#wait(250);
      const scan = await this.#scan();
      const now = new Map(scan.controls.map((control) => [control.path, control]));
      const pairs = controls.flatMap((control) => { const found = now.get(control.path); return found ? [found] : []; });
      const scale = width / scan.width;
      if (scan.width > width * 1.2) this.#problem({ kind: "not made for phones", screen: 1, size, detail: "The page has no viewport tag for phones, so a phone shows it tiny", sure: true });
      if (!pairs.length) this.#problem({ kind: "missing", screen: screen.id, size, detail: "None of its buttons are there", sure: false });
      else {
        this.#about(screen, "missing", controls.filter((control) => !now.has(control.path)), "Not there at this size", size);
        for (const [cover, names] of grouped(pairs.filter((control) => control.coveredBy !== undefined), (control) => control.coveredBy!)) {
          this.#problem({ kind: "covered", screen: screen.id, controls: names, size, detail: `Can't be pressed, as something else is in front: ${cover}`, sure: true });
        }
        this.#about(screen, "off screen", pairs.filter((control) => control.outside), "Outside the window, and the page doesn't scroll to it", size, true);
        this.#about(screen, "cut off", pairs.filter((control) => control.edge), "Partly past the edge of the window", size);
        if (scale > 0.8) this.#about(screen, "too small", pairs.filter((control) => control.point && Math.min(control.box.width, control.box.height) < SMALLEST_TARGET), `Under ${SMALLEST_TARGET} pixels high or wide, so easy to miss with a finger`, size, true);
      }
    }
    await this.page.send("Emulation.clearDeviceMetricsOverride");
    await this.#wait(250);
  }

  async #keyboard(screen: Screen, controls: MenuControl[]): Promise<void> {
    await this.#call("blur");
    const reached = new Set<string>();
    for (let press = 0; press < Math.min(controls.length + 4, 40); press += 1) {
      await this.#key("Tab", 15);
      const path = await this.#call("focused") as string;
      if (reached.has(path)) break;
      if (path) reached.add(path);
    }
    const missed = controls.filter((control) => !control.grouped && !reached.has(control.path));
    if (!missed.length) { await this.#call("blur"); return; }
    if (missed.length < controls.length) {
      this.#about(screen, "keyboard", missed, "Tab doesn't reach it, so it takes a mouse or a finger", undefined, true);
      await this.#call("blur");
      return;
    }
    // A game may have its own arrow keys instead.
    await this.#call("blur");
    await this.#call("begin");
    for (const key of ["ArrowDown", "ArrowRight"]) await this.#key(key);
    if ((await this.#effects()).touched || await this.#call("focused")) return;
    this.#problem({ kind: "keyboard", screen: screen.id, detail: "Neither Tab nor the arrow keys reach any button here", sure: true });
  }

  async #escape(screen: Screen): Promise<void> {
    const before = await this.#scan();
    await this.#key("Escape");
    // The browser takes the mouse back on Escape, which a sent key doesn't do.
    await this.#call("unlock");
    const to = await this.#arrived(screen, "Escape", before, await this.#settle(before));
    this.#errors(screen, undefined, "when Escape was pressed");
    if (to) return;
    this.#problem({ kind: "escape", screen: screen.id, detail: screen.controls.length ? "Escape does nothing here" : "Escape does nothing here, and there is no button to pause or leave with", sure: false });
  }

  async #type(screen: Screen, control: MenuControl): Promise<void> {
    const found = await this.#bring(control);
    if (!found) return;
    await this.#click(found.point);
    const was = await this.#value(control);
    // The letters a game listens to are the ones it may keep from its own fields.
    for (const key of ["w", "a", "s", "d", "1", "2"]) await this.#key(key, 15);
    await this.#wait(100);
    const now = await this.#value(control);
    if (now === was) this.#problem({ kind: "typing", screen: screen.id, controls: [control.name], detail: "Clicked and typed wasd12, and nothing was written", sure: false });
    else if (was === "" && typeof now === "string" && /^1?2?$/.test(now)) this.#problem({ kind: "typing", screen: screen.id, controls: [control.name], detail: "Typed wasd12, and the letters weren't written; the game may be taking them as its keys", sure: false });
    this.#errors(screen, control, `when typing in ${control.name}`);
    await this.#call("blur");
  }

  /** Presses the ways between screens twice, as an impatient player does, and Escape while the next one loads. */
  async #pressTwice(): Promise<void> {
    const seen = new Set<number>();
    const ways = this.#screens.flatMap((from) => this.#edges.get(from.id)!.filter((edge) => edge.key).map((edge) => ({ from, key: edge.key!, to: this.#screens[edge.to - 1]! })))
      .filter(({ to }) => to.id > 1 && !seen.has(to.id) && seen.add(to.id)).sort((a, b) => a.to.controls.length - b.to.controls.length).slice(0, 6);
    for (const { from, key, to } of ways) {
      if (this.#over()) { this.#unfinished ??= "Time ran out before every button was pressed twice"; return; }
      if (!await this.#goTo(from)) continue;
      const found = await this.#bring(key);
      if (!found) continue;
      const before = await this.#scan();
      await this.#click(found.point, 20);
      await this.#click(found.point, 20);
      if (!to.controls.length) for (let press = 0; press < 2; press += 1) await this.#key("Escape");
      await this.#call("unlock");
      const scan = await this.#settle(before, to);
      const wrong = this.#errors(from, key, `when ${key.name} was pressed twice quickly${to.controls.length ? "" : ", then Escape"}`, "pressed twice");
      const there = this.#find(scan);
      if (wrong || !to.controls.length || there === to) continue;
      const where = there === from ? "stays on this screen" : there ? `leads to screen ${there.id}` : `leads to a screen with ${usable(scan).map((control) => control.name).slice(0, 4).join(", ") || "no buttons"}`;
      this.#problem({ kind: "pressed twice", screen: from.id, controls: [key.name], detail: `Pressed twice quickly it ${where}, not to screen ${to.id}`, sure: false });
    }
  }

  /** Whether Enter does what a click does, once a screen. */
  async #enter(): Promise<void> {
    for (const screen of this.#screens) {
      const edge = this.#edges.get(screen.id)!.find((way) => way.key && (way.key.kind === "button" || way.key.kind === "link"));
      if (!edge?.key || this.#problems.some((problem) => problem.kind === "keyboard" && problem.screen === screen.id && (!problem.controls || problem.controls.includes(edge.key!.name)))) continue;
      if (this.#over()) { this.#unfinished ??= "Time ran out before Enter was tried on every screen"; return; }
      if (!await this.#goTo(screen) || !await this.#call("focus", edge.key.path, edge.key.name)) continue;
      const before = await this.#scan();
      await this.#key("Enter");
      const scan = await this.#settle(before, this.#screens[edge.to - 1]);
      if (same(before, scan)) this.#problem({ kind: "keyboard", screen: screen.id, controls: [edge.key.name], detail: "Enter does nothing while it is selected, though a click works", sure: true });
    }
  }

  /** Changes every setting, loads the game again and looks whether they stayed. */
  async #keeps(): Promise<void> {
    for (const screen of this.#screens) {
      const settings = usable(screen.scan).filter((control) => ["toggle", "range", "select"].includes(control.kind) && control.value !== undefined);
      if (!settings.length || screen.note) continue;
      if (this.#over()) { this.#unfinished ??= "Time ran out before the settings were checked"; return; }
      await this.#restart();
      if (!await this.#goTo(screen)) continue;
      const changed: { control: MenuControl; was: unknown; now: unknown }[] = [];
      const was = new Map<MenuControl, unknown>();
      for (const control of settings) { was.set(control, await this.#value(control)); await this.#use(control); }
      for (const control of settings) { const now = await this.#value(control); if (now !== was.get(control)) changed.push({ control, was: was.get(control), now }); }
      if (!changed.length) continue;
      const save = usable(await this.#scan()).find((control) => /^(save|apply|ok|okay|done|confirm)\b/i.test(control.name));
      if (save) await this.#use(save);
      await this.#wait(600);
      await this.#restart(true);
      if (!await this.#onlyGo(screen)) continue;
      const lost: MenuControl[] = [];
      for (const { control, was: first, now } of changed) { const kept = await this.#value(control); if (kept !== now && kept === first) lost.push(control); }
      this.#about(screen, "not kept", lost, "Changed, then back as it was after the page was loaded again");
      this.#errors(screen, undefined, "with changed settings");
    }
  }

  /** `#goTo` without starting over, which would forget the settings. */
  async #onlyGo(target: Screen): Promise<boolean> {
    let scan = await this.#scan();
    const here = this.#find(scan);
    for (const step of here ? this.#route(here.id, target.id) ?? [] : []) {
      if (step.key) await this.#use(step.key); else if (!step.alone) await this.#key("Escape");
      scan = await this.#settle(scan, this.#screens[step.to - 1]);
    }
    return same(scan, target.scan);
  }

  /** Screens nothing pressed leads back from. */
  #ways(): void {
    const first = new Set([1]);
    for (let grew = true; grew;) {
      grew = false;
      for (const screen of this.#screens) if (!first.has(screen.id) && this.#edges.get(screen.id)!.some((edge) => first.has(edge.to))) { first.add(screen.id); grew = true; }
    }
    for (const screen of this.#screens) {
      if (first.has(screen.id) || !screen.explored) continue;
      const others = this.#edges.get(screen.id)!.map((edge) => edge.to).filter((to) => to !== screen.id);
      // Said once, on the screen where it ends.
      if (others.length) continue;
      const untried = Boolean(screen.note) || this.#notPressed.some((entry) => entry.screen === screen.id);
      this.#problem({ kind: "no way back", screen: screen.id, detail: `Nothing here leads anywhere else${screen.controls.length ? "" : "; if this is the game itself, playing on may"}${untried ? "; not every button was tried" : ""}`, sure: screen.controls.length > 0 && !untried });
    }
  }

  /** Says each new console error once; true when there was one. */
  #errors(screen: Screen, control: MenuControl | undefined, when: string, kind: MenuProblem["kind"] = "error"): boolean {
    const all = this.page.errors();
    const fresh = all.slice(this.#errorsRead).filter((message) => !/pointer ?lock/i.test(message));
    this.#errorsRead = all.length;
    for (const message of new Set(fresh)) {
      if (this.#errorsSaid.has(message)) continue;
      this.#errorsSaid.add(message);
      this.#problem({ kind, screen: screen.id, ...(control ? { controls: [control.name] } : {}), detail: `Console error ${when}: ${message.slice(0, 300)}`, sure: !message.startsWith("Failed to load resource") });
    }
    return fresh.length > 0;
  }

  /** One problem for all the controls of a screen it is about. */
  #about(screen: Screen, kind: MenuProblem["kind"], controls: MenuControl[], detail: string, size?: string, sure = false): void {
    if (controls.length) this.#problem({ kind, screen: screen.id, controls: controls.map((control) => control.name), ...(size ? { size } : {}), detail, sure });
  }

  /** The same button is on many screens; what is wrong with it is said once. */
  #problem(problem: MenuProblem): void {
    const known = this.#problems.filter((other) => other.kind === problem.kind && other.size === problem.size && other.detail === problem.detail);
    const controls = problem.controls?.filter((name) => !known.some((other) => other.controls?.includes(name)));
    if (problem.controls ? !controls!.length : known.some((other) => other.screen === problem.screen)) return;
    this.#problems.push({ ...problem, ...(controls ? { controls } : {}) });
  }

  async #click(point: { x: number; y: number }, hold = 40): Promise<void> {
    const send = (type: string, extra: object = {}) => this.page.send("Input.dispatchMouseEvent", { type, ...point, ...extra });
    await send("mouseMoved");
    await send("mousePressed", { button: "left", clickCount: 1 });
    await this.#wait(hold);
    await send("mouseReleased", { button: "left", clickCount: 1 });
  }

  async #key(key: string, after = 50): Promise<true> {
    const event = keyboardEvent(key);
    // Enter only presses a button when it comes with its character.
    const text = key === "Enter" ? { text: "\r" } : {};
    await this.page.send("Input.dispatchKeyEvent", { type: "keyDown", ...event, ...text });
    await this.page.send("Input.dispatchKeyEvent", { type: "keyUp", ...event });
    await this.#wait(after);
    return true;
  }

  async #bring(control: MenuControl) {
    return await this.#call("bring", control.path, control.name) as { point: { x: number; y: number }; box: { x: number; y: number; width: number; height: number } } | null;
  }
  async #value(control: MenuControl): Promise<unknown> { return await this.#call("value", control.path, control.name) ?? undefined; }
  async #scan(): Promise<MenuScan> { return await this.#call("scan") as MenuScan; }
  async #effects(): Promise<MenuEffects> { return await this.#call("effects") as MenuEffects; }

  /** Asks the page, waiting out a load it is in the middle of. */
  async #call(name: string, ...values: unknown[]): Promise<unknown> {
    this.page.alive();
    const until = Date.now() + 15_000;
    for (;;) {
      this.signal?.throwIfAborted();
      const limit = new AbortController();
      const answer = await Promise.race([
        this.page.evaluate(`globalThis.__manfredMenus ? { answer: globalThis.__manfredMenus.${name}(${values.map((value) => JSON.stringify(value)).join(", ")}) } : undefined`).catch(() => undefined),
        abortableDelay(Math.max(0, until - Date.now()), limit.signal).catch(() => undefined),
      ]) as { answer: unknown } | undefined;
      limit.abort();
      if (answer) return answer.answer;
      if (Date.now() >= until) throw new Stuck();
      await this.#wait(100);
    }
  }

  async #wait(milliseconds: number): Promise<void> { await abortableDelay(milliseconds, this.signal); }
}

class Stuck extends Error {}

/** What a player could press now. */
export function usable(scan: MenuScan): MenuControl[] {
  return scan.controls.filter((control) => control.point && !control.disabled);
}

function keyOf(control: MenuControl): string { return `${control.path}|${plain(control.name)}`; }

/** A name without what a press changes in it: numbers, and the state after a colon. */
function plain(name: string): string {
  return name.toLowerCase().replace(/\d+/g, "#").replace(/[:·]?\s*\b(on|off|yes|no|low|medium|high|enabled|disabled)$/, "").slice(0, 60);
}

/** Whether two looks at the page show the same screen, though a label or a number changed. */
export function same(a: MenuScan, b: MenuScan): boolean {
  const left = new Map(usable(a).map((control) => [control.path, plain(control.name)]));
  const right = new Map(usable(b).map((control) => [control.path, plain(control.name)]));
  const headings = plain(a.heading) === plain(b.heading);
  if (!left.size || !right.size) return left.size === right.size && headings;
  const shared = [...left.keys()].filter((path) => right.has(path));
  if (shared.length / (left.size + right.size - shared.length) < 0.75) return false;
  const alike = shared.filter((path) => left.get(path) === right.get(path)).length / shared.length;
  return headings ? alike >= 0.5 : shared.length >= 3 && alike >= 0.8;
}

function grouped(controls: MenuControl[], by: (control: MenuControl) => string): Map<string, string[]> {
  const groups = new Map<string, string[]>();
  for (const control of controls) groups.set(by(control), [...groups.get(by(control)) ?? [], control.name]);
  return groups;
}
