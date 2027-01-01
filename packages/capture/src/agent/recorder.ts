/**
 * The in-page half of the scenario recorder (`motionpr record`). It runs after the agent and
 * before any page script, listens to what the user does, and tells Node about each action and
 * about the motion it caused. It only listens: no event is stopped, nothing is added to the page.
 *
 * The agent does the observing. Each action opens with `beginStep()`, as a captured step does;
 * once the page has settled, `collect()` says whether anything moved and the window is closed,
 * so what the recorder calls motion is what a capture of the scenario will find.
 */
import { cssAttrValue, isLikelyGeneratedId } from "@motionpr/core/identity";
import type { CollectResult, MotionprAgentApi, TriggerKind } from "@motionpr/core/protocol";
import type {
  LateMotion,
  RecordedMotion,
  RecordedTarget,
  RecorderMessage,
  RecorderNoteCode,
} from "./recorder-messages.ts";
import { nameOf, selectorFor } from "./recorder-selectors.ts";

export interface RecorderOptions {
  /** Global function that carries messages to Node; removed from the page at once. */
  binding: string;
  motionprIdAttribute: string;
  testIdAttribute: string;
  /** `capture.waitForAnimationsTimeout` and `capture.settleTime`, as in a capture. */
  settleTimeout: number;
  settleTime: number;
}

export interface RecorderApi {
  start(options: RecorderOptions): void;
  /** Ends what is in progress (a wheel gesture, motion that is still running). */
  flush(timeoutMs: number): Promise<void>;
}

/** A pointer that moved further than this between press and release dragged. */
const DRAG_PX = 8;
/** Motion that starts this long after the pointer entered an element is a hover effect. */
const HOVER_MS = 500;
/** A wheel gesture ends after this long without an event. */
const WHEEL_QUIET_MS = 160;
const WHEEL_MAX_EVENTS = 100;
/** Motion this long after an action is still its doing, when a new element shows it. */
const LATE_NEW_MS = 5000;
/** … and when an element that was there before moves (a timer in the page). */
const LATE_MS = 1000;

const CONTROLS =
  'button, a[href], area[href], input, textarea, select, option, label, summary, [role="button"], [role="link"], [role="tab"], [role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"], [role="option"], [role="switch"], [role="checkbox"], [role="radio"], [role="treeitem"], [role="combobox"], [contenteditable=""], [contenteditable="true"]';
/** Where in the element the click lands matters. */
const SURFACES = new Set(["canvas", "video", "svg", "img", "iframe", "embed", "object"]);
const FILLED_BY_VALUE = new Set([
  "color",
  "date",
  "datetime-local",
  "month",
  "range",
  "time",
  "week",
]);
const NOT_TYPED = new Set(["button", "submit", "reset", "image", "checkbox", "radio", "file"]);
const MODIFIER_KEYS = new Set([
  "Shift",
  "Control",
  "Alt",
  "Meta",
  "AltGraph",
  "CapsLock",
  "NumLock",
  "ScrollLock",
  "Fn",
  "Dead",
  "Process",
  "Unidentified",
]);
/** Keys that edit text; the `fill` step carries the result. */
const EDITING_KEYS = new Set([
  "Backspace",
  "Delete",
  "Home",
  "End",
  "ArrowLeft",
  "ArrowRight",
  "PageUp",
  "PageDown",
]);
/** With Ctrl or Cmd, the browser's own shortcuts and the clipboard. */
const BROWSER_SHORTCUTS = new Set([..."rtwnqlcxvazy0+-="]);

interface Action {
  seq: number;
  kind: TriggerKind | "load";
  at: number;
  /** When the page was last found still after this action; null while it settles. */
  settledAt: number | null;
  moved: boolean;
  /** Animations of a hover effect that was still playing when the action began. */
  carried: number;
}

interface PointerDown {
  el: Element;
  target: RecordedTarget;
  button: number;
  x: number;
  y: number;
  position: { x: number; y: number } | null;
  modified: boolean;
  dragged: boolean;
  done: boolean;
}

interface WheelGesture {
  target: RecordedTarget | null;
  position: { x: number; y: number } | null;
  deltaX: number;
  deltaY: number;
  events: number;
  startedAt: number;
  lastAt: number;
  timer: number;
}

export function createRecorder(win: Window & typeof globalThis): RecorderApi {
  const doc = win.document;
  let started = false;
  let options: RecorderOptions;
  let agent: MotionprAgentApi;
  let post: (message: RecorderMessage) => void = () => undefined;

  let action: Action = { seq: 0, kind: "load", at: 0, settledAt: null, moved: false, carried: 0 };
  let down: PointerDown | null = null;
  let wheel: WheelGesture | null = null;
  /** Elements that were in the page when the action began, or when it last settled. */
  let present = new WeakSet<Element>();
  /** Endless animations that were running then. */
  let endless = 0;
  let hovered: Element[] = [];
  /** Elements the pointer entered lately. */
  let entered: { el: Element; at: number }[] = [];
  let left: Element[] = [];
  /** The element whose hover effect is playing. */
  let hovering: Element | null = null;
  let settling: Promise<void> | null = null;
  const noted = new Set<string>();

  const now = () => win.performance.now();
  const note = (code: RecorderNoteCode, detail?: string) => {
    const key = `${code}:${detail ?? ""}`;
    if (noted.has(key)) return;
    noted.add(key);
    post({ type: "note", code, ...(detail ? { detail: detail.slice(0, 200) } : {}) });
  };

  const identity = () => options;
  function describe(el: Element): RecordedTarget {
    const { selector, confidence } = selectorFor(el, identity());
    return {
      selector: selector.slice(0, 1000),
      confidence,
      name: nameOf(el, identity())?.slice(0, 80) ?? null,
      tag: el.tagName.toLowerCase(),
    };
  }

  /**
   * Selectors of the elements that have an id of their own, in document order. A scenario tells a
   * page from the one before it by the first of them that only the new page has.
   */
  function marks(limit: number): string[] {
    const out = new Set<string>();
    for (const name of [options.motionprIdAttribute, options.testIdAttribute, "id"])
      for (const el of doc.querySelectorAll(`[${name}]`)) {
        if (out.size >= limit) return [...out];
        const value = el.getAttribute(name) ?? "";
        if (!value || value.length > 100 || (name === "id" && isLikelyGeneratedId(value))) continue;
        const box = el.getBoundingClientRect();
        if (box.width > 0 && box.height > 0) out.add(`[${name}="${cssAttrValue(value)}"]`);
      }
    return [...out];
  }

  const pathOf = (event: Event): Element[] =>
    event.composedPath().filter((n): n is Element => n instanceof win.Element);

  /** Playwright's ` position`: from the top-left corner of the element's padding box. */
  function offsetIn(el: Element, x: number, y: number): { x: number; y: number } {
    const box = el.getBoundingClientRect();
    return {
      x: Math.max(0, Math.round(x - box.left - el.clientLeft)),
      y: Math.max(0, Math.round(y - box.top - el.clientTop)),
    };
  }

  // ------------------------------------------------------------------------------------------
  // Actions and the motion they cause
  // ------------------------------------------------------------------------------------------

  function snapshot(): void {
    present = new WeakSet(doc.getElementsByTagName("*"));
    endless = agent.pending().infinite;
    agent.noteScrollPositions();
  }

  /** The user did something: what moves from here on is its doing. */
  function begin(kind: TriggerKind): void {
    // A hover effect may still play when the click comes: both belong to one checkpoint then, as
    // they do when a capture moves the pointer there and clicks at once. The agent counts motion
    // from the action on, so the effect is carried over.
    const effect = hovering !== null || (action.settledAt !== null && hoverTarget() !== null);
    const carried = effect ? agent.pending().finite : 0;
    hovering = null;
    if (kind !== "scroll-motion") endWheel(false);
    snapshot();
    action = { seq: action.seq + 1, kind, at: now(), settledAt: null, moved: false, carried };
    agent.beginStep(action.seq, kind);
  }

  function summarize(result: CollectResult, settled: boolean): RecordedMotion {
    const shown = result.animations.filter((a) => a.meta.finishedOnCreation !== true);
    // A picture nobody may read says nothing about whether it moved.
    const pictures = result.pixelTracks.filter((t) => t.blocked === null);
    const names = [
      ...shown.map((a) => a.element.key),
      ...result.scrollTracks.map((t) => (t.wrapper ? `scroll of ${t.wrapper.key}` : "page scroll")),
      ...pictures.map((t) => t.element.key),
    ];
    return {
      animations: shown.length + action.carried,
      endless: shown.filter((a) => a.timing.iterations === "infinite").length,
      scroll: result.scrollTracks.length,
      pixels: pictures.length,
      elements: [...new Set(names)].slice(0, 5).map((n) => n.slice(0, 200)),
      settled,
    };
  }

  const amount = (m: RecordedMotion) => m.animations + m.scroll + m.pixels;

  /** Waits for the page to settle; `done` runs only if nothing else happened meanwhile. */
  function settle(done: (settled: boolean) => void): void {
    const { seq } = action;
    const run = agent.waitForSettle(options.settleTimeout, options.settleTime).then((result) => {
      if (settling === run) settling = null;
      if (action.seq === seq) done(result.settled);
    });
    settling = run;
  }

  /** Reports the motion of the current action, once it is over. */
  function settleAction(late: LateMotion | null = null): void {
    const mine = action;
    settle((settled) => {
      const motion = summarize(agent.collect(), settled);
      action.carried = 0;
      mine.settledAt = now();
      if (amount(motion) > 0) {
        mine.moved = true;
        agent.openWindow();
      }
      snapshot();
      if (mine.kind === "load" && !late) post({ type: "loaded", motion, marks: marks(100) });
      else post({ type: "settled", motion, ...(late ? { late } : {}) });
    });
  }

  /** An animated element that was not in the page before, as something to wait for. */
  function newlyShown(): RecordedTarget | null {
    const targets: Element[] = [];
    for (const animation of doc.getAnimations()) {
      const target =
        animation.effect instanceof win.KeyframeEffect ? animation.effect.target : null;
      if (target?.isConnected && !present.has(target)) targets.push(target);
    }
    if (!targets.length)
      for (const a of agent.collect().animations) {
        const host = a.element.selector.split(" >> ")[0];
        if (!host) continue;
        try {
          const el = doc.querySelector(host);
          if (el && !present.has(el)) targets.push(el);
        } catch {
          // not a CSS selector
        }
      }
    const described = targets.slice(0, 20).map(describe);
    return described.find((t) => t.confidence !== "low") ?? described[0] ?? null;
  }

  /** What the pointer entered lately and is still over, when that can have started the motion. */
  function hoverTarget(): Element | null {
    const t = now();
    entered = entered.filter((e) => t - e.at < HOVER_MS && e.at >= action.at);
    const over = hovered.filter((el) => entered.some((e) => e.el === el));
    if (!over.length) return null;
    // Leaving an element animates it back: that is not an effect of what the pointer is on now.
    const outer = left.at(-1);
    const targets = doc
      .getAnimations()
      .map((a) => (a.effect instanceof win.KeyframeEffect ? a.effect.target : null))
      .filter((el): el is Element => el !== null);
    if (outer?.isConnected && targets.length && targets.every((el) => outer.contains(el)))
      return null;
    const half = (win.innerWidth * win.innerHeight) / 2;
    const fits = (el: Element) => {
      const box = el.getBoundingClientRect();
      return box.width * box.height <= half;
    };
    return (
      over.find((el) => fits(el) && el.matches(CONTROLS)) ??
      over.find((el) => fits(el) && describe(el).confidence !== "low") ??
      over[0]!
    );
  }

  /**
   * Once per frame, while nothing is settling: motion that began by itself is the hover the
   * pointer just made, a late effect of the last action, or the page's own (then it is left out).
   */
  function watch(): void {
    win.requestAnimationFrame(watch);
    if (settling || wheel || down || action.settledAt === null) return;
    const state = agent.pending();
    if (state.finite === 0 && state.infinite <= endless) return;
    const target = hoverTarget();
    if (target) {
      const described = describe(target);
      hovering = target;
      settle((settled) => {
        hovering = null;
        const motion = summarize(agent.collect(), settled);
        agent.openWindow();
        snapshot();
        if (amount(motion) === 0) return;
        action = { ...action, kind: "hover", at: now(), settledAt: now(), moved: true };
        post({ type: "hover", target: described, motion });
      });
      return;
    }
    const after = now() - action.at;
    const shown = after <= LATE_NEW_MS ? newlyShown() : null;
    if (shown || (!action.moved && after <= LATE_MS)) {
      settleAction({ after: Math.round(after), appeared: shown });
      return;
    }
    settle(() => {
      agent.openWindow();
      snapshot();
    });
  }

  // ------------------------------------------------------------------------------------------
  // Pointer
  // ------------------------------------------------------------------------------------------

  function onPointerOver(event: PointerEvent): void {
    const path = pathOf(event);
    const t = now();
    const fresh = path.filter((el) => !hovered.includes(el));
    const gone = hovered.filter((el) => !path.includes(el));
    if (gone.length) left = gone;
    hovered = path;
    for (const el of fresh) entered.push({ el, at: t });
    if (entered.length > 400) entered.splice(0, entered.length - 400);
    if (hovering && !path.includes(hovering)) {
      // Passed over: its effect is not a step. What the pointer is on now may have one.
      hovering = null;
      settling = null;
      action = { ...action, seq: action.seq + 1 };
    }
  }

  /** A label stands for its control, unless that is drawn by other elements (a custom checkbox). */
  function clickable(control: Element | undefined): Element | undefined {
    if (!(control instanceof win.HTMLLabelElement) || !control.control) return control;
    const input = control.control;
    const box = input.getBoundingClientRect();
    const style = win.getComputedStyle(input);
    const drawn =
      box.width > 2 && box.height > 2 && style.visibility === "visible" && style.opacity !== "0";
    return drawn ? input : control;
  }

  function onPointerDown(event: PointerEvent): void {
    const path = pathOf(event);
    const first = path[0];
    if (!first) return;
    const control = clickable(path.find((el) => el.matches(CONTROLS)));
    const el = control ?? first;
    const placed = !control || SURFACES.has(el.tagName.toLowerCase());
    const target = describe(el);
    begin("click");
    down = {
      el,
      target,
      button: event.button,
      x: event.clientX,
      y: event.clientY,
      position: placed ? offsetIn(el, event.clientX, event.clientY) : null,
      modified: event.ctrlKey || event.metaKey || event.shiftKey || event.altKey,
      dragged: false,
      done: false,
    };
  }

  function onPointerMove(event: PointerEvent): void {
    if (!down || down.done) return;
    if (Math.hypot(event.clientX - down.x, event.clientY - down.y) > DRAG_PX) down.dragged = true;
  }

  /** The press became a click. `clicks` counts the clicks of one multi-click. */
  function click(at: PointerDown, clicks: number): void {
    at.done = true;
    down = null;
    const { el } = at;
    if (el instanceof win.HTMLSelectElement) return settleAction();
    if (at.modified) {
      note("MODIFIER_CLICK", at.target.selector);
      return settleAction();
    }
    post({
      type: "click",
      target: at.target,
      button: at.button === 2 ? "right" : at.button === 1 ? "middle" : "left",
      clickCount: Math.min(3, Math.max(1, clicks)),
      ...(at.position ? { position: at.position } : {}),
    });
    settleAction();
  }

  function onClick(event: MouseEvent): void {
    // A click without a press comes from the keyboard, or from the label of a control.
    if (!down || down.done || down.button !== event.button) return;
    if (down.dragged) return;
    click(down, event.detail);
  }

  function onPointerUp(): void {
    const at = down;
    if (!at) return;
    // `click` follows in the same task; it does not when the press changed the page.
    win.setTimeout(() => {
      if (at.done) return;
      if (!at.dragged) return click(at, 1);
      at.done = true;
      if (down === at) down = null;
      if (!(at.el instanceof win.HTMLInputElement && at.el.type === "range"))
        note("DRAG", at.target.selector);
      settleAction();
    });
  }

  function onPointerCancel(): void {
    if (!down) return;
    down = null;
    settleAction();
  }

  // ------------------------------------------------------------------------------------------
  // Keyboard and form controls
  // ------------------------------------------------------------------------------------------

  function editable(el: Element | undefined): HTMLElement | null {
    if (el instanceof win.HTMLTextAreaElement) return el;
    if (el instanceof win.HTMLInputElement) return NOT_TYPED.has(el.type) ? null : el;
    if (!(el instanceof win.HTMLElement) || !el.isContentEditable) return null;
    let host: HTMLElement = el;
    while (host.parentElement?.isContentEditable) host = host.parentElement;
    return host;
  }

  function isSecret(el: Element): boolean {
    if (el instanceof win.HTMLInputElement && el.type === "password") return true;
    return /(^|\s)(cc-(number|csc|exp|exp-month|exp-year)|one-time-code|current-password|new-password)(\s|$)/i.test(
      el.getAttribute("autocomplete") ?? "",
    );
  }

  let filling: Element | null = null;
  /** Fields whose type was `password` at any time: a "show password" button changes it. */
  const secrets = new WeakSet<Element>();

  function onInput(event: Event): void {
    const source = pathOf(event)[0];
    if (source instanceof win.HTMLSelectElement) return;
    const el = editable(source);
    if (!el) return;
    if (isSecret(el)) secrets.add(el);
    const secret = secrets.has(el);
    if (down && !down.done && down.el === el) {
      // A range input answers the press itself: its value is the step.
      down.done = true;
      down = null;
    }
    if (filling !== el || action.kind !== "fill") begin("fill");
    else action = { ...action, seq: action.seq + 1, settledAt: null };
    filling = el;
    const value =
      el instanceof win.HTMLInputElement || el instanceof win.HTMLTextAreaElement
        ? el.value
        : el.innerText;
    post({
      type: "fill",
      target: describe(el),
      value: secret ? null : value.slice(0, 10_000),
    });
    settleAction();
  }

  function onChange(event: Event): void {
    const el = pathOf(event)[0];
    if (el instanceof win.HTMLSelectElement) note("SELECT", describe(el).selector);
    else if (el instanceof win.HTMLInputElement && el.type === "file")
      note("FILE", describe(el).selector);
  }

  function keyName(event: KeyboardEvent): string {
    const mac = /mac/i.test(win.navigator.platform);
    const printable = event.key.length === 1;
    const combined = event.ctrlKey || event.metaKey || event.altKey;
    const main = mac ? event.metaKey : event.ctrlKey;
    const other = mac ? event.ctrlKey : event.metaKey;
    // With Alt (Option), `key` is the character the layout types, not the key.
    const key =
      event.key === " "
        ? "Space"
        : printable && event.altKey && /^(Key[A-Z]|Digit\d)$/.test(event.code)
          ? event.code
          : printable && combined
            ? event.key.toLowerCase()
            : event.key;
    return [
      ...(main ? ["ControlOrMeta"] : []),
      ...(other ? [mac ? "Control" : "Meta"] : []),
      ...(event.altKey ? ["Alt"] : []),
      ...(event.shiftKey && (!printable || combined || event.key === " ") ? ["Shift"] : []),
      key,
    ].join("+");
  }

  function onKeyDown(event: KeyboardEvent): void {
    const { key } = event;
    if (event.repeat || event.isComposing || MODIFIER_KEYS.has(key)) return;
    const command = event.ctrlKey || event.metaKey;
    if (command && BROWSER_SHORTCUTS.has(key.toLowerCase())) return;
    if (/^F(5|11|12)$/.test(key)) return;
    if (event.altKey && /^Arrow(Left|Right)$/.test(key)) return;
    const field = editable(pathOf(event)[0]);
    if (field && !command) {
      if (key.length === 1 || EDITING_KEYS.has(key)) return;
      const input = field instanceof win.HTMLInputElement;
      if (!input && (key === "Enter" || key.startsWith("Arrow"))) return;
      if (input && FILLED_BY_VALUE.has(field.type) && key.startsWith("Arrow")) return;
    }
    begin("press");
    filling = null;
    post({ type: "press", key: keyName(event).slice(0, 60) });
    settleAction();
  }

  // ------------------------------------------------------------------------------------------
  // Wheel
  // ------------------------------------------------------------------------------------------

  /** The scroll container a wheel event moves; null for the document. */
  function scroller(path: Element[], dx: number, dy: number): Element | null {
    const horizontal = Math.abs(dx) > Math.abs(dy);
    for (const el of path) {
      if (el === doc.documentElement || el === doc.body || el === doc.scrollingElement) return null;
      const style = win.getComputedStyle(el);
      const room = horizontal ? el.scrollWidth - el.clientWidth : el.scrollHeight - el.clientHeight;
      if (room > 1 && /^(auto|scroll)$/.test(horizontal ? style.overflowX : style.overflowY))
        return el;
    }
    return null;
  }

  function endWheel(thenSettle: boolean): void {
    const g = wheel;
    if (!g) return;
    wheel = null;
    win.clearTimeout(g.timer);
    const deltaX = Math.round(g.deltaX);
    const deltaY = Math.round(g.deltaY);
    if (deltaX || deltaY)
      post({
        type: "wheel",
        target: g.target,
        deltaX,
        deltaY,
        steps: Math.min(WHEEL_MAX_EVENTS, g.events),
        interval:
          g.events > 1
            ? Math.min(1000, Math.max(1, Math.round((g.lastAt - g.startedAt) / (g.events - 1))))
            : 16,
        ...(g.position ? { position: g.position } : {}),
      });
    if (thenSettle) settleAction();
  }

  function onWheel(event: WheelEvent): void {
    if (event.ctrlKey) return; // zoom
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? win.innerHeight : 1;
    const dx = event.deltaX * unit;
    const dy = event.deltaY * unit;
    if (!dx && !dy) return;
    const t = now();
    const turned = (a: number, b: number) => Math.abs(a) > 1 && Math.abs(b) > 1 && a * b < 0;
    if (
      wheel &&
      (turned(wheel.deltaY, dy) || turned(wheel.deltaX, dx) || wheel.events >= WHEEL_MAX_EVENTS)
    )
      endWheel(false);
    if (!wheel) {
      const el = scroller(pathOf(event), dx, dy);
      const target = el ? describe(el) : null;
      const centre = doc.elementFromPoint(win.innerWidth / 2, win.innerHeight / 2);
      const path: Element[] = [];
      for (let at = centre; at; at = at.parentElement) path.push(at);
      // The step's default is the viewport's centre: only said when that would scroll another box.
      const elsewhere = !el && scroller(path, dx, dy) !== null;
      begin("scroll-motion");
      wheel = {
        target,
        position: el
          ? offsetIn(el, event.clientX, event.clientY)
          : elsewhere
            ? { x: Math.round(event.clientX), y: Math.round(event.clientY) }
            : null,
        deltaX: 0,
        deltaY: 0,
        events: 0,
        startedAt: t,
        lastAt: t,
        timer: 0,
      };
    }
    wheel.deltaX += dx;
    wheel.deltaY += dy;
    wheel.events++;
    wheel.lastAt = t;
    win.clearTimeout(wheel.timer);
    wheel.timer = win.setTimeout(() => endWheel(true), WHEEL_QUIET_MS);
  }

  // ------------------------------------------------------------------------------------------

  function trusted<E extends Event>(handler: (event: E) => void): (event: Event) => void {
    return (event) => {
      if (!event.isTrusted) return;
      try {
        handler(event as E);
      } catch (error) {
        // Recording must never break the page it records.
        note("RECORDER_ERROR", String(error));
      }
    };
  }

  /**
   * A navigation the page makes (a link, a form, `location`), not one the user made in the
   * browser's own interface: that one is a `goto` step.
   */
  function watchNavigation(): void {
    const navigation = (win as unknown as { navigation?: EventTarget }).navigation;
    navigation?.addEventListener("navigate", (event) => {
      const e = event as Event & {
        hashChange?: boolean;
        downloadRequest?: string | null;
        destination?: { sameDocument?: boolean };
      };
      if (e.hashChange || e.downloadRequest != null || e.destination?.sameDocument !== false)
        return;
      post({ type: "leaving", after: Math.round(now() - action.at), marks: marks(400) });
    });
  }

  function listen<E extends Event>(type: string, handler: (event: E) => void): void {
    win.addEventListener(type, trusted(handler), { capture: true, passive: true });
  }

  return {
    start(given) {
      if (started) return;
      started = true;
      options = given;
      const w = win as unknown as Record<string, unknown>;
      const binding = w[options.binding];
      delete w[options.binding];
      if (typeof binding !== "function" || !win.__MOTIONPR_AGENT__) return;
      post = (message) => {
        // The page may be gone before the answer comes.
        Promise.resolve((binding as (m: RecorderMessage) => unknown)(message)).catch(
          () => undefined,
        );
      };
      if (win.top !== win) {
        // Steps act on the page itself; say so once when a frame inside it is used.
        listen("pointerdown", () => note("IFRAME"));
        return;
      }
      if (!/^https?:$/.test(win.location.protocol)) return;
      agent = win.__MOTIONPR_AGENT__;
      post({ type: "document", url: win.location.href });
      win.addEventListener("pageshow", (event) => {
        if (event.persisted) post({ type: "document", url: win.location.href });
      });
      watchNavigation();
      listen("pointerover", onPointerOver);
      listen("pointerdown", onPointerDown);
      listen("pointermove", onPointerMove);
      listen("pointerup", onPointerUp);
      listen("pointercancel", onPointerCancel);
      listen("click", onClick);
      listen("auxclick", onClick);
      listen<MouseEvent>("contextmenu", (event) => {
        if (down && !down.done && down.button === event.button) click(down, 1);
      });
      listen("input", onInput);
      listen("change", onChange);
      listen("keydown", onKeyDown);
      listen("wheel", onWheel);
      doc.addEventListener("DOMContentLoaded", () => agent.noteScrollPositions(), { once: true });
      const loaded = () => {
        agent.noteScrollPositions();
        if (action.seq === 0) {
          action = { ...action, at: now() };
          settleAction();
        }
        win.requestAnimationFrame(watch);
      };
      if (doc.readyState === "complete") loaded();
      else win.addEventListener("load", loaded, { once: true });
    },
    async flush(timeoutMs) {
      endWheel(true);
      const deadline = new Promise<void>((resolve) => win.setTimeout(resolve, timeoutMs));
      while (settling) {
        const waiting: Promise<void> = settling;
        const ended = await Promise.race([waiting.then(() => true), deadline.then(() => false)]);
        if (!ended) return;
      }
    },
  };
}
