/**
 * What the in-page recorder tells Node. Types only, shared by both halves; Node checks every
 * message (`record/messages.ts`), because it comes from a page.
 */

/** An element a step acts on. */
export interface RecordedTarget {
  /** A Playwright selector that matched exactly this element. */
  selector: string;
  /** `low`: the selector is a position in the page, or one of several equal elements. */
  confidence: "high" | "medium" | "low";
  /** Its accessible name, test id or id, for the checkpoint's label. */
  name: string | null;
  tag: string;
}

/** The motion an action caused, counted as a capture would. */
export interface RecordedMotion {
  animations: number;
  /** How many of them repeat forever. */
  endless: number;
  /** Scrollers that moved. */
  scroll: number;
  /** Canvases and videos whose picture moved (`capture.pixelMotion`). */
  pixels: number;
  /** Keys of (some of) the elements that moved. */
  elements: string[];
  /** False when it was still running after `capture.waitForAnimationsTimeout`. */
  settled: boolean;
}

/** Motion that began after the page had already been still, `after` ms from the action. */
export interface LateMotion {
  after: number;
  /** An animated element the page did not have before: something a scenario can wait for. */
  appeared: RecordedTarget | null;
}

export interface Point {
  x: number;
  y: number;
}

export type RecorderMessage =
  | { type: "document"; url: string }
  /** The page is navigating by itself (a link, a form, a script), `after` ms from the action. */
  | { type: "leaving"; after: number; marks: string[] }
  /** The document has loaded and settled. `marks`: selectors of elements it has (see `marks`). */
  | { type: "loaded"; motion: RecordedMotion; marks: string[] }
  | {
      type: "click";
      target: RecordedTarget;
      button: "left" | "right" | "middle";
      clickCount: number;
      position?: Point;
    }
  | { type: "hover"; target: RecordedTarget; motion: RecordedMotion }
  /** `value` is null for passwords, card numbers and one-time codes: they stay in the page. */
  | { type: "fill"; target: RecordedTarget; value: string | null }
  | { type: "press"; key: string }
  | {
      type: "wheel";
      target: RecordedTarget | null;
      deltaX: number;
      deltaY: number;
      steps: number;
      interval: number;
      position?: Point;
    }
  | { type: "settled"; motion: RecordedMotion; late?: LateMotion }
  | { type: "note"; code: RecorderNoteCode; detail?: string };

/** What the recorder saw and has no step for. */
export const RECORDER_NOTE_CODES = [
  "DRAG",
  "SELECT",
  "FILE",
  "MODIFIER_CLICK",
  "IFRAME",
  "RECORDER_ERROR",
] as const;
export type RecorderNoteCode = (typeof RECORDER_NOTE_CODES)[number];
