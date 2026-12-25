// The page's side of game_use's checkMenus, on trial; see docs/runtime.md#abilities-on-trial.

/** A button, link, field or anything else that shows a hand, as the page has it now. */
export interface MenuControl {
  /** Its place in the page, from the nearest id. */
  path: string;
  kind: "button" | "link" | "toggle" | "range" | "select" | "text" | "other input";
  name: string;
  value?: string;
  disabled: boolean;
  /** Already the chosen one of its group, so pressing it may rightly do nothing. */
  selected: boolean;
  /** A tab, radio or menu item, which a keyboard reaches with arrows. */
  grouped: boolean;
  /** Elements built alike share this. */
  pattern: string;
  /** Where another site or window opens. */
  leaves?: string;
  box: { x: number; y: number; width: number; height: number };
  /** Where a press lands on it; left out when nothing of it can be pressed. */
  point?: { x: number; y: number };
  coveredBy?: string;
  /** What covers it is most of the window, as behind a dialog. */
  behind?: boolean;
  outside?: boolean;
  /** Part of it is past the window's edge, and the page doesn't scroll there. */
  edge?: boolean;
  /** Its text doesn't fit in it. */
  clipped?: boolean;
}

export interface MenuScan {
  heading: string;
  controls: MenuControl[];
  canvas: boolean;
  frames: number;
  width: number;
}

export interface MenuEffects { touched: number; kinds: string[] }

/**
 * Runs before the game's own code. Lists what can be pressed, notices what a
 * press changes, and answers what would open a window of the system's own.
 */
export const MENU_SCRIPT = String.raw`(() => {
  if (globalThis.__manfredMenus) return;
  const kinds = new Set(), idleKinds = new Set();
  const wrap = (owner, name, kind, instead) => {
    const real = owner && owner[name];
    if (typeof real !== "function") return;
    try { owner[name] = function (...args) { kinds.add(kind); return instead ? instead(...args) : real.apply(this, args); }; } catch {}
  };
  wrap(window, "alert", "dialog", () => undefined);
  wrap(window, "confirm", "dialog", () => false);
  wrap(window, "prompt", "dialog", () => null);
  wrap(window, "print", "dialog", () => undefined);
  wrap(window, "open", "new window", () => null);
  wrap(window, "fetch", "network");
  wrap(Element.prototype, "requestFullscreen", "full screen", async () => undefined);
  wrap(Element.prototype, "requestPointerLock", "mouse lock");
  wrap(Storage.prototype, "setItem", "saved data");
  wrap(HTMLMediaElement.prototype, "play", "sound");
  for (const type of [window.AudioBufferSourceNode, window.OscillatorNode]) wrap(type && type.prototype, "start", "sound");
  wrap(window.Clipboard && Clipboard.prototype, "writeText", "clipboard", async () => undefined);
  wrap(window.Navigator && Navigator.prototype, "share", "share sheet", async () => undefined);
  // A page that asks before it is left would keep the check from starting over.
  window.addEventListener("beforeunload", (event) => event.stopImmediatePropagation(), true);

  const clean = (value, limit = 80) => String(value || "").replace(/\s+/g, " ").trim().slice(0, limit);
  const all = (selector, root = document) => {
    const found = [...root.querySelectorAll(selector)];
    for (const element of root.querySelectorAll("*")) if (element.shadowRoot) found.push(...all(selector, element.shadowRoot));
    return found;
  };
  const up = (node) => node.parentNode || node.host;
  const seen = (element) => {
    const box = element.getBoundingClientRect();
    return box.width > 1 && box.height > 1 && element.checkVisibility({ opacityProperty: true, visibilityProperty: true });
  };
  const pathOf = (element) => {
    const parts = [];
    for (let node = element; node && node !== document.body && node !== document.documentElement;) {
      if (node.id) { parts.unshift("#" + node.id); break; }
      const parent = node.parentElement, root = node.getRootNode();
      parts.unshift(node.tagName.toLowerCase() + ":" + [...(parent || root).children].indexOf(node));
      node = parent || root.host;
    }
    return parts.join(">");
  };
  const REAL = "button, a[href], input:not([type=hidden]), select, textarea, summary, [onclick], " +
    ["button", "link", "tab", "menuitem", "switch", "checkbox", "radio", "slider", "option"].map((role) => "[role=" + role + "]").join(", ");
  const hand = (element) => getComputedStyle(element).cursor === "pointer";
  const list = () => {
    const real = all(REAL);
    const known = new Set(real);
    const room = innerWidth * innerHeight / 2;
    // A game's own buttons are often plain boxes that show a hand.
    const plain = all("div, span, li, img, svg, td, p, label").filter((element) => {
      if (known.has(element) || !hand(element) || element.parentElement && hand(element.parentElement)) return false;
      if (element.control && known.has(element.control)) return false;
      const box = element.getBoundingClientRect();
      if (box.width * box.height > room) return false;
      for (let node = up(element); node; node = up(node)) if (known.has(node)) return false;
      return !real.some((other) => element.contains(other));
    });
    return [...real, ...plain].slice(0, 200);
  };
  // A hidden checkbox is pressed on its label.
  const shownFor = (element) => seen(element) ? element : [...(element.labels || [])].find(seen);
  const nameOf = (element) => {
    const by = element.getAttribute("aria-labelledby");
    const label = element.labels && element.labels[0];
    const inner = element.matches("input, select, textarea") ? "" : element.innerText || element.textContent;
    const push = element.matches("input[type=button], input[type=submit], input[type=reset]") ? element.value : "";
    return clean(element.getAttribute("aria-label") || by && document.getElementById(by)?.innerText || inner || push || label?.innerText
      || element.title || element.getAttribute("alt") || element.querySelector?.("[alt], [title]")?.getAttribute("alt") || element.placeholder || element.name || element.id || "") || "(no name)";
  };
  const kindOf = (element) => {
    const role = element.getAttribute("role"), type = element.tagName === "INPUT" ? element.type : "";
    if (type === "checkbox" || type === "radio" || role === "switch" || role === "checkbox" || role === "radio" || element.hasAttribute("aria-pressed")) return "toggle";
    if (type === "range") return "range";
    if (element.tagName === "SELECT") return "select";
    if (element.tagName === "TEXTAREA" || ["text", "search", "tel", "url", "email", "number"].includes(type)) return "text";
    if (type && !["button", "submit", "reset", "image"].includes(type)) return "other input";
    return element.tagName === "A" ? "link" : "button";
  };
  const valueOf = (element) => {
    if (element.type === "checkbox" || element.type === "radio") return String(element.checked);
    for (const name of ["aria-checked", "aria-pressed", "aria-valuenow"]) if (element.hasAttribute(name)) return element.getAttribute(name);
    return element.matches("input, select, textarea") && element.type !== "password" ? element.value : undefined;
  };
  const at = (x, y) => {
    let hit = document.elementFromPoint(x, y);
    while (hit && hit.shadowRoot) {
      const inner = hit.shadowRoot.elementFromPoint(x, y);
      if (!inner || inner === hit) break;
      hit = inner;
    }
    return hit;
  };
  const partOf = (hit, element, shown) => {
    for (let node = hit; node; node = up(node)) if (node === element || node === shown || node.tagName === "LABEL" && node.control === element) return true;
    return false;
  };
  const scrolls = (element) => {
    if (element === document.scrollingElement) return getComputedStyle(element).overflowY !== "hidden" && (!document.body || getComputedStyle(document.body).overflowY !== "hidden")
      && (element.scrollHeight > innerHeight + 1 || element.scrollWidth > innerWidth + 1);
    const style = getComputedStyle(element);
    return /auto|scroll/.test(style.overflowY) && element.scrollHeight > element.clientHeight + 1 || /auto|scroll/.test(style.overflowX) && element.scrollWidth > element.clientWidth + 1;
  };
  const press = (element, shown) => {
    // A link over two lines has a box with room beside it.
    const box = shown.getClientRects()[0] || shown.getBoundingClientRect();
    let hit, covering;
    for (const [across, down] of [[0.5, 0.5], [0.25, 0.5], [0.75, 0.5], [0.5, 0.25], [0.5, 0.75]]) {
      const x = box.x + box.width * across, y = box.y + box.height * down;
      if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) continue;
      hit = at(x, y);
      if (partOf(hit, element, shown)) return { point: { x, y } };
      covering ||= hit;
    }
    return { covering };
  };
  // Whether an ancestor that doesn't scroll cuts all of it away, as a slide of a carousel.
  const cutAway = (shown) => {
    const box = shown.getBoundingClientRect(), x = box.x + box.width / 2, y = box.y + box.height / 2;
    if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) return true;
    for (let node = shown.parentElement; node && node !== document.body; node = node.parentElement) {
      if (getComputedStyle(node).overflow === "visible") continue;
      const edge = node.getBoundingClientRect();
      if (x < edge.left || x > edge.right || y < edge.top || y > edge.bottom) return true;
    }
    return false;
  };
  const reach = (element, shown, keep) => {
    const found = press(element, shown);
    if (found.point || !cutAway(shown)) return found;
    const held = [];
    for (let node = shown.parentElement; node; node = node.parentElement) if (scrolls(node)) held.push([node, node.scrollTop, node.scrollLeft]);
    if (!held.length) return { outside: true };
    shown.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
    const after = press(element, shown);
    const out = after.point ? after : cutAway(shown) ? { outside: true } : after;
    if (!keep) for (const [node, top, left] of held) node.scrollTo({ top, left, behavior: "instant" });
    return { ...out, scrolled: true };
  };
  const describe = (element) => {
    const shown = shownFor(element);
    if (!shown) return undefined;
    const style = getComputedStyle(shown);
    if (style.pointerEvents === "none" && !element.disabled) return undefined;
    const role = element.getAttribute("role") || "", path = pathOf(element);
    const { point, covering, outside, scrolled } = reach(element, shown);
    // A label is pressed too, so a small checkbox in a large one is easy to hit.
    const label = kindOf(element) === "toggle" && element.labels && [...element.labels].find(seen);
    const box = (label || shown).getBoundingClientRect();
    const cover = covering && covering.getBoundingClientRect();
    let leaves;
    if (element.tagName === "A" && element.href) {
      const to = new URL(element.href, location.href);
      if (/^https?:$/.test(to.protocol) ? to.origin !== location.origin : to.protocol !== "javascript:") leaves = to.host || to.protocol;
      else if (element.target && element.target !== "_self") leaves = "a new window";
    }
    return {
      path, kind: kindOf(element), name: nameOf(element), value: valueOf(element), leaves,
      disabled: Boolean(element.disabled || element.getAttribute("aria-disabled") === "true" || element.closest("[inert]")),
      selected: ["aria-selected", "aria-current", "aria-pressed"].some((name) => element.hasAttribute(name) && element.getAttribute(name) !== "false")
        || element.type === "radio" && element.checked || /(^|[-_ ])(active|selected|current|chosen|on)([-_ ]|$)/i.test(element.getAttribute("class") || ""),
      grouped: ["tab", "radio", "menuitem", "option"].includes(role) || element.type === "radio",
      pattern: path.replace(/:\d+/g, ":*") + "." + (element.getAttribute("class") || ""),
      box: { x: Math.round(box.x), y: Math.round(box.y), width: Math.round(box.width), height: Math.round(box.height) },
      point: point && { x: Math.round(point.x), y: Math.round(point.y) }, outside,
      coveredBy: point || outside ? undefined : covering ? clean(covering.id && "#" + covering.id || nameOf(covering), 40) : undefined,
      behind: cover ? cover.width * cover.height > innerWidth * innerHeight / 2 : undefined,
      edge: Boolean(point) && !scrolled && !scrolls(document.scrollingElement) && (box.left < -4 || box.top < -4 || box.right > innerWidth + 4 || box.bottom > innerHeight + 4),
      clipped: element.matches("button, a, [role=button]") && style.overflowX !== "visible" && shown.scrollWidth > shown.clientWidth + 2 && clean(shown.innerText).length > 0,
    };
  };
  const find = (path, name) => {
    const elements = list().filter(shownFor);
    const same = elements.filter((element) => pathOf(element) === path);
    return same.find((element) => nameOf(element) === name) || same[0] || elements.find((element) => nameOf(element) === name);
  };

  let touched = new Set();
  const idle = new WeakSet();
  const take = (records) => { for (const { target } of records) { const element = target.nodeType === 1 ? target : target.parentElement; if (element) touched.add(element); } };
  const observer = new MutationObserver(take);
  const observe = () => {
    const how = { subtree: true, childList: true, characterData: true, attributes: true };
    observer.observe(document, how);
    for (const element of document.querySelectorAll("*")) if (element.shadowRoot) observer.observe(element.shadowRoot, how);
  };
  const api = {
    scan() {
      const controls = list().map(describe).filter(Boolean);
      const heading = clean(all("h1, h2, h3, [role=heading]").filter(seen).map((element) => element.innerText).join(" / "), 120);
      return { heading, controls, canvas: all("canvas").some(seen), frames: document.querySelectorAll("iframe").length, width: innerWidth };
    },
    begin() { observe(); observer.takeRecords(); touched = new Set(); kinds.clear(); },
    /** What changed since begin did so by itself, and doesn't count later. */
    idle() { take(observer.takeRecords()); for (const element of touched) idle.add(element); for (const kind of kinds) idleKinds.add(kind); },
    effects() {
      take(observer.takeRecords());
      return { touched: [...touched].filter((element) => !idle.has(element)).length, kinds: [...kinds].filter((kind) => !idleKinds.has(kind)) };
    },
    bring(path, name) {
      const element = find(path, name), shown = element && shownFor(element);
      if (!shown) return null;
      const { point } = reach(element, shown, true);
      return point ? { point, box: shown.getBoundingClientRect().toJSON() } : null;
    },
    value(path, name) { const element = find(path, name); return element ? valueOf(element) ?? null : null; },
    choose(path, name) {
      const element = find(path, name);
      const other = element && [...element.options].find((option) => !option.disabled && option.value !== element.value);
      if (!other) return false;
      element.value = other.value;
      for (const type of ["input", "change"]) element.dispatchEvent(new Event(type, { bubbles: true }));
      return true;
    },
    focus(path, name) {
      const element = find(path, name);
      element?.focus();
      return Boolean(element) && element.getRootNode().activeElement === element;
    },
    blur() { document.activeElement?.blur?.(); },
    focused() {
      let element = document.activeElement;
      while (element?.shadowRoot?.activeElement) element = element.shadowRoot.activeElement;
      return element && element !== document.body ? pathOf(element) : "";
    },
    unlock() { if (document.pointerLockElement) document.exitPointerLock(); },
  };
  Object.defineProperty(globalThis, "__manfredMenus", { value: api });
})()`;
