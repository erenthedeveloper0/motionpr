/**
 * Turns what the recorder saw into scenario steps. Pure: the same messages give the same steps,
 * whatever browser sent them.
 *
 * An action that moved something is followed by `waitForAnimations` and a `capture` named after
 * it; an action that did not is only a step. Actions in quick succession share the checkpoint of
 * the last one, as they share its motion.
 */
import { joinUrl, type Step } from "@motionpr/core";
import type {
  LateMotion,
  RecordedMotion,
  RecordedTarget,
  RecorderMessage,
  RecorderNoteCode,
} from "../agent/recorder-messages.ts";

/** Something a recording does not reproduce, or that deserves a look. */
export interface RecordingNote {
  code:
    | RecorderNoteCode
    | "FRAGILE_SELECTOR"
    | "SECRET"
    | "TIMED_MOTION"
    | "NOT_SETTLED"
    | "NO_MOTION"
    | "UNKNOWN_KEY"
    | "TOO_LONG"
    | "POPUP";
  message: string;
  /** Index of the step it is about. */
  step?: number;
}

/** A value that stayed in the page: the scenario reads it from an environment variable. */
export interface RecordedSecret {
  step: number;
  env: string;
}

export type RecorderEvent =
  | { type: "step"; index: number; step: Step }
  | { type: "capture"; label: string; motion: RecordedMotion }
  | { type: "note"; note: RecordingNote };

/** Most steps a recording keeps; a scenario this long would exceed its timeout anyway. */
export const MAX_RECORDED_STEPS = 400;

const MESSAGES: Record<RecorderNoteCode, string> = {
  DRAG: "A drag was not recorded: scenarios have no drag step.",
  SELECT:
    "Choosing an option of a <select> was not recorded: scenarios have no step for it. `press` with the option's first letter often does it.",
  FILE: "Choosing a file was not recorded: scenarios have no step for it.",
  MODIFIER_CLICK: "A click with a modifier key was not recorded: scenarios click without one.",
  IFRAME:
    "Actions inside an iframe were not recorded: steps act on the page. Record the frame's own URL instead.",
  RECORDER_ERROR: "The recorder failed on an event; that action may be missing.",
};

/** A label or id from any text: `Open menu…` → `open-menu`. Empty when nothing usable is left. */
export function slug(text: string, max = 40): string {
  return text
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, max)
    .replace(/^-+|-+$/g, "");
}

const NAMED_KEY =
  /^(Arrow(Up|Down|Left|Right)|Backspace|Delete|End|Enter|Escape|Home|Insert|Page(Up|Down)|Space|Tab|F([1-9]|1\d|2[0-4])|Key[A-Z]|Digit\d)$/;

/** Whether Playwright can press the key (`Shift+Tab`, `ControlOrMeta+k`, `?`). */
export function isPressable(key: string): boolean {
  let rest = key;
  for (let m; (m = /^(ControlOrMeta|Control|Meta|Alt|Shift)\+(?=.)/.exec(rest));)
    rest = rest.slice(m[0].length);
  return NAMED_KEY.test(rest) || /^[\x21-\x7e]$/.test(rest);
}

const movedAt = (m: RecordedMotion) => m.animations + m.scroll + m.pixels > 0;

interface OpenAction {
  /** Base of the checkpoint's label. */
  label: string;
  kind: RecorderMessage["type"] | "load";
  settled: boolean;
  /** The page navigated because of it: its motion is the new document's. */
  navigated?: boolean;
}

/** A navigation longer after the action than this is not one Playwright's click waits for. */
const SLOW_NAVIGATION_MS = 300;

export interface StepBuilderOptions {
  /** `baseURL` the scenario's `goto` steps are relative to; absolute URLs without it. */
  baseURL?: string;
  onEvent?: (event: RecorderEvent) => void;
}

export class StepBuilder {
  readonly steps: Step[] = [];
  readonly notes: RecordingNote[] = [];
  readonly secrets: RecordedSecret[] = [];
  /** The first document: what the scenario opens. */
  url: string | null = null;
  #open: OpenAction | null = null;
  #labels = new Set<string>();
  #full = false;
  /** The page announced that it is leaving, and what it had. */
  #leaving: { after: number; marks: Set<string> } | null = null;
  readonly #options: StepBuilderOptions;

  constructor(options: StepBuilderOptions = {}) {
    this.#options = options;
  }

  add(message: RecorderMessage): void {
    if (this.#full) return;
    if (this.steps.length >= MAX_RECORDED_STEPS) {
      this.#full = true;
      this.note(
        "TOO_LONG",
        `The recording stopped after ${MAX_RECORDED_STEPS} steps. Record shorter scenarios, one per interaction.`,
      );
      return;
    }
    if (message.type !== "document" && message.type !== "loaded" && message.type !== "settled")
      this.#leaving = null;
    switch (message.type) {
      case "leaving":
        this.#leaving = { after: message.after, marks: new Set(message.marks) };
        return;
      case "document":
        return this.#document(message.url);
      case "click":
        return this.#click(message);
      case "hover": {
        this.#push({ type: "hover", selector: message.target.selector }, message.target);
        this.#open = { label: this.#name("hover", message.target), kind: "hover", settled: false };
        return this.#settle(message.motion);
      }
      case "fill":
        return this.#fill(message.target, message.value);
      case "press": {
        if (!isPressable(message.key)) {
          this.note("UNKNOWN_KEY", `The key ${JSON.stringify(message.key)} was not recorded.`);
          return;
        }
        this.#push({ type: "press", key: message.key });
        const key = /(?:^|\+)([^+]+|\+)$/.exec(message.key)?.[1] ?? "";
        this.#open = { label: `press-${slug(key) || "key"}`, kind: "press", settled: false };
        return;
      }
      case "wheel": {
        const { target, deltaX, deltaY, steps, interval, position } = message;
        this.#push(
          {
            type: "wheel",
            ...(target ? { selector: target.selector } : {}),
            ...(deltaX ? { deltaX } : {}),
            ...(deltaY ? { deltaY } : {}),
            ...(steps > 1 ? { steps, interval } : {}),
            ...(position ? { position } : {}),
          },
          target ?? undefined,
        );
        const named = target ? this.#name("scroll", target) : "scroll";
        this.#open = { label: named, kind: "wheel", settled: false };
        return;
      }
      case "loaded":
        this.#arrive(message.marks);
        return this.#settle(message.motion);
      case "settled":
        return this.#settle(message.motion, message.late);
      case "note":
        return this.note(
          message.code,
          message.detail ? `${MESSAGES[message.code]} (${message.detail})` : MESSAGES[message.code],
        );
    }
  }

  note(code: RecordingNote["code"], message: string, step?: number): void {
    const note: RecordingNote = { code, message, ...(step === undefined ? {} : { step }) };
    this.notes.push(note);
    this.#options.onEvent?.({ type: "note", note });
  }

  /** Closes the recording: the last action gets its checkpoint, and a scenario has one at least. */
  finish(): void {
    const open = this.#open;
    if (open && !open.settled && open.kind !== "load") {
      this.#wait(open);
      this.#capture(open.label, null);
    }
    this.#open = null;
    if (this.steps.some((s) => s.type === "capture")) return;
    this.note(
      "NO_MOTION",
      "Nothing moved while recording. The scenario captures the page after its last step.",
    );
    this.#capture("final", null);
  }

  #document(url: string): void {
    if (this.url === null) {
      this.url = url;
      this.#open = { label: "load", kind: "load", settled: false };
      return;
    }
    // A page that replaces itself while it loads, or a page the last action opened: the steps so
    // far lead there by themselves.
    if (this.#open && (this.#leaving || !this.#open.settled)) {
      this.#open.settled = false;
      this.#open.navigated = true;
      return;
    }
    const last = this.steps.at(-1);
    const base = this.#options.baseURL;
    const path = base ? relativeTo(base, url) : null;
    const step: Step = path === null ? { type: "goto", url } : { type: "goto", path };
    if (last?.type === "goto") this.steps.pop();
    this.#push(step);
    const name = slug(new URL(url).pathname);
    this.#open = { label: name ? `load-${name}` : "load", kind: "load", settled: false };
  }

  /**
   * After a navigation an action caused, the next steps must not run in the page it left: waits
   * for the first element that only the new page has.
   */
  #arrive(marks: readonly string[]): void {
    const left = this.#leaving;
    this.#leaving = null;
    if (!this.#open?.navigated || this.#open.kind === "load") return;
    const mark = marks.find((m) => !left?.marks.has(m));
    if (mark) this.#push({ type: "waitFor", selector: mark });
    else if (left && left.after > SLOW_NAVIGATION_MS)
      this.#push({ type: "wait", duration: Math.ceil((left.after + 300) / 100) * 100 });
  }

  #click(message: Extract<RecorderMessage, { type: "click" }>): void {
    const { target, button, clickCount, position } = message;
    const step: Step = {
      type: "click",
      selector: target.selector,
      ...(button === "left" ? {} : { button }),
      ...(clickCount > 1 ? { clickCount } : {}),
      ...(position ? { position } : {}),
    };
    if (clickCount > 1) {
      // The browser counts the clicks of a double click; the step does it at once.
      const from = this.steps.findLastIndex((s) => s.type === "click");
      const before = from === -1 ? undefined : this.steps[from];
      const between = this.steps.slice(from + 1);
      if (
        before?.type === "click" &&
        before.selector === step.selector &&
        between.every((s) => s.type === "waitForAnimations" || s.type === "capture")
      ) {
        for (const s of between) if (s.type === "capture") this.#labels.delete(s.label);
        this.steps.splice(from);
      }
    }
    this.#push(step, target);
    this.#open = { label: this.#name("click", target), kind: "click", settled: false };
  }

  #fill(target: RecordedTarget, value: string | null): void {
    const last = this.steps.at(-1);
    // Typing is one step with the final value. The click that focused the field stays: it moves
    // the pointer there, and with it whatever the pointer leaves.
    const known = last?.type === "fill" && last.selector === target.selector;
    if (known) this.steps.pop();
    const index = this.steps.length;
    this.#push({ type: "fill", selector: target.selector, value: value ?? "" }, target, known);
    if (value === null) {
      const env = `MOTIONPR_${(slug(target.name ?? "") || "secret").replace(/-/g, "_").toUpperCase()}`;
      if (!this.secrets.some((s) => s.step === index)) this.secrets.push({ step: index, env });
      if (!this.notes.some((n) => n.code === "SECRET" && n.message.includes(env)))
        this.note(
          "SECRET",
          `The value typed into ${target.selector} was not recorded. The scenario reads it from the environment variable ${env}.`,
          index,
        );
    }
    this.#open = { label: this.#name("fill", target), kind: "fill", settled: false };
  }

  #settle(motion: RecordedMotion, late?: LateMotion): void {
    const open = this.#open;
    if (!open) return;
    if (!movedAt(motion)) {
      // A wheel step returns before the scroll it started is over.
      if (!open.settled && open.kind === "wheel") this.#wait(open);
      open.settled = true;
      return;
    }
    open.settled = true;
    if (late?.appeared) {
      this.#push({ type: "waitFor", selector: late.appeared.selector }, late.appeared);
      this.#push({ type: "waitForAnimations" });
    } else if (late) {
      const duration = Math.ceil((late.after + 100) / 50) * 50;
      this.#push({ type: "wait", duration });
      this.#push({ type: "waitForAnimations" });
      this.note(
        "TIMED_MOTION",
        `Motion began ${late.after} ms after the action, on a timer: the scenario waits ${duration} ms for it. A \`waitFor\` step on something the page shows then is more reliable.`,
        this.steps.length - 2,
      );
    } else this.#wait(open);
    const label = this.#capture(open.label, motion);
    if (!motion.settled)
      this.note(
        "NOT_SETTLED",
        `Motion was still running when "${label}" was recorded: raise capture.waitForAnimationsTimeout, or leave the element out with ignore.selectors.`,
      );
  }

  #wait(open: OpenAction): void {
    this.#push({ type: open.kind === "wheel" ? "waitForScrollSettled" : "waitForAnimations" });
  }

  #capture(base: string, motion: RecordedMotion | null): string {
    let label = base;
    for (let n = 2; this.#labels.has(label); n++) label = `${base}-${n}`;
    this.#labels.add(label);
    this.#push({ type: "capture", label });
    if (motion) this.#options.onEvent?.({ type: "capture", label, motion });
    return label;
  }

  #push(step: Step, target?: RecordedTarget, known = false): void {
    const index = this.steps.push(step) - 1;
    this.#options.onEvent?.({ type: "step", index, step });
    if (target?.confidence === "low" && !known)
      this.note(
        "FRAGILE_SELECTOR",
        `${target.selector} depends on the element's position in the page. Give the element a data-testid, a label or an accessible name.`,
        index,
      );
  }

  /** `click` on "Open menu" → `open-menu`; other actions say what they are. */
  #name(kind: "click" | "hover" | "fill" | "scroll", target: RecordedTarget): string {
    const name = slug(target.name ?? "") || slug(target.tag) || "element";
    return kind === "click" && target.name && slug(target.name) ? name : `${kind}-${name}`;
  }
}

/** `url` as a path that `joinUrl(base, path)` resolves back to it, or null on another site. */
export function relativeTo(base: string, url: string): string | null {
  const from = new URL(base);
  const to = new URL(url);
  if (from.origin !== to.origin) return null;
  const root = from.pathname.endsWith("/") ? from.pathname : `${from.pathname}/`;
  const at = `${to.pathname}/` === root ? root : to.pathname;
  if (!at.startsWith(root)) return null;
  const path = `/${at.slice(root.length)}${to.search}${to.hash}`;
  const back = new URL(joinUrl(base, path));
  return back.pathname === at && back.search === to.search && back.hash === to.hash ? path : null;
}
