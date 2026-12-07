/**
 * MotionPR adapter for Motion, the library formerly Framer Motion
 * (`@erenthedeveloper0/motionpr/motion`).
 *
 * Motion reports every animation it starts to an optional inspector, `globalThis.__MOTION_INSPECT__`
 * (since motion-dom 13.5): `animate()`, `motion` components and layout animations, with the
 * options they run with. The adapter installs itself there (chaining an inspector that was
 * already installed) and needs no change to how the application animates:
 *
 * - Values Motion hands to the Web Animations API are recorded by MotionPR's native collector;
 *   the adapter claims them, so they are labelled `source: motion` with their spring.
 * - Values Motion runs on its own frame loop are reported by `collect()` with their timing, easing
 *   or spring, and replayed without callbacks: the value at a time comes from the animation's own
 *   generator and is written to the element's render state, which Motion then renders, exactly
 *   as it does each frame. Application callbacks (`onUpdate`, motion value subscribers) never run.
 * - Layout animations are recorded with their spring and their start and end boxes, and replayed
 *   from those boxes when the frames the page showed follow them.
 *
 * Outside a MotionPR capture (no agent in the page) `createMotionInstrumentation()` installs
 * nothing.
 */
import {
  AGENT_GLOBAL,
  PROTOCOL_VERSION,
  SUPPORTED_ENGINE_RANGES,
  type AdapterAnimation,
  type AdapterCapability,
  type AdapterClaim,
  type AdapterDiagnostic,
  type AdapterSpring,
  type MetaValue,
  type MotionprAdapter,
  type PlaybackDirection,
  type PlayStateValue,
  type ProvenanceValue,
} from "@motionpr/core/protocol";
import { describeSpring, resolveSpring } from "@motionpr/core/spring";

/** Motion versions this adapter is tested against. */
export const SUPPORTED_MOTION_RANGE: string = SUPPORTED_ENGINE_RANGES.motion;
const ADAPTER_ID = "motion";
const INSPECT_GLOBAL = "__MOTION_INSPECT__";
const CAPABILITIES: readonly AdapterCapability[] = ["animations", "replay", "waapi-claims"];
/** Upper bound on remembered animations (long-lived pages start many). */
const MAX_ENTRIES = 4000;
/** Layout progress runs from 0 to this value in Motion. */
const LAYOUT_PROGRESS = 1000;
/** Frames on which a layout animation's rendered box is checked against its start and end boxes. */
const LAYOUT_CHECK_FRAMES = 2;

// ---------------------------------------------------------------------------------------------
// Structural view of what Motion hands its inspector (no runtime dependency on motion)
// ---------------------------------------------------------------------------------------------

/** What Motion passes to `globalThis.__MOTION_INSPECT__`. */
export interface MotionInspectRecord {
  kind: string;
  animation: unknown;
  options?: Record<string, unknown>;
  node?: unknown;
  timestamp?: number;
}

/** A Motion render node (`MotionNode`, a component's visual element). */
interface RenderNodeLike {
  current?: unknown;
  latestValues: Record<string, unknown>;
  render(): void;
}

/** Members of Motion's per-value animations (15: `ValueTrack`; 13.5–14: `JSAnimation`). */
interface ValueAnimationLike {
  options?: Record<string, unknown>;
  state?: string;
  startTime?: number | null;
  speed?: number;
  playbackSpeed?: number;
  calculatedDuration?: number | null;
  totalDuration?: number;
  resolvedDuration?: number;
  generator?: { next(t: number): { value: unknown; done: boolean } };
  mirroredGenerator?: { next(t: number): { value: unknown; done: boolean } };
  mixKeyframes?: (v: number) => unknown;
  sampleTime?: (t: number) => unknown;
  native?: unknown;
  animation?: unknown;
  isTransform?: boolean;
  group?: { isJS?: boolean } | null;
  /** Motion 15: the value's plan, with the transition as declared. */
  plan?: { base?: { ease?: unknown } };
  parent?: { driver?: DriverLike; state?: string; playbackSpeed?: number; tracks?: unknown[] };
  driver?: DriverLike;
  value?: { get?(): unknown };
}

interface DriverLike {
  start(keepAlive?: boolean): void;
  stop(): void;
}

interface AxisLike {
  min: number;
  max: number;
}
interface BoxLike {
  x: AxisLike;
  y: AxisLike;
}
interface AxisDeltaLike {
  translate: number;
  scale: number;
  originPoint: number;
}

/** A projection node, as layout animations report it. */
interface ProjectionNodeLike {
  instance?: unknown;
  layout?: { layoutBox?: BoxLike };
  targetDelta?: { x: AxisDeltaLike; y: AxisDeltaLike };
  animationEdges?: number[];
  edgeValues?: unknown;
  latestValues?: Record<string, unknown>;
  options?: { layoutId?: unknown };
}

// ---------------------------------------------------------------------------------------------
// Value names → CSS properties
// ---------------------------------------------------------------------------------------------

const TRANSFORM_VALUES = new Set([
  "transform",
  "x",
  "y",
  "z",
  "translateX",
  "translateY",
  "translateZ",
  "scale",
  "scaleX",
  "scaleY",
  "scaleZ",
  "rotate",
  "rotateX",
  "rotateY",
  "rotateZ",
  "skew",
  "skewX",
  "skewY",
  "perspective",
  "transformPerspective",
]);

/** The CSS property (or `attr:` form) a Motion value renders to. */
export function cssPropertyOf(name: string): string {
  if (name.startsWith("--")) return name;
  if (TRANSFORM_VALUES.has(name)) return "transform";
  if (name === "originX" || name === "originY" || name === "originZ") return "transform-origin";
  if (name === "pathLength" || name === "pathSpacing") return "stroke-dasharray";
  if (name === "pathOffset") return "stroke-dashoffset";
  if (/^attr[A-Z]/.test(name)) return `attr:${name.slice(4).toLowerCase()}`;
  return name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
}

const SPRING_KEYS = [
  "stiffness",
  "damping",
  "mass",
  "duration",
  "bounce",
  "visualDuration",
  "restDelta",
  "restSpeed",
] as const;

const num = (v: unknown): number | undefined =>
  typeof v === "number" && Number.isFinite(v) ? v : undefined;

function isSpringType(type: unknown): boolean {
  if (type === "spring") return true;
  return typeof type === "function" && "applyToOptions" in type;
}

/**
 * The spring a value animation runs with, as declared. Motion turns a spring that composes with
 * an element's other transforms into keyframes with a traced easing, keeping the declaration in
 * `options.curve` (`stiffness,damping,mass,duration,bounce,visualDuration,restDelta,restSpeed`).
 */
export function springOptions(options: Record<string, unknown>): AdapterSpring | null {
  const out: AdapterSpring = {};
  if (typeof options["curve"] === "string") {
    const parts = options["curve"].split(",");
    SPRING_KEYS.forEach((key, i) => {
      const part = parts[i];
      if (part !== undefined && part !== "") {
        const v = Number(part);
        if (Number.isFinite(v)) out[key] = v;
      }
    });
  } else if (isSpringType(options["type"])) {
    for (const key of SPRING_KEYS) {
      const v = num(options[key]);
      if (v !== undefined) out[key] = v;
    }
  } else {
    return null;
  }
  // Motion takes visualDuration in seconds and durations in ms internally.
  if (out.visualDuration !== undefined) out.visualDuration = round(out.visualDuration * 1000);
  const velocity = num(options["velocity"]);
  if (velocity) out.velocity = velocity;
  const keyframes = options["keyframes"];
  if (Array.isArray(keyframes) && keyframes.length >= 2) {
    const from = keyframes[0];
    const to = keyframes[keyframes.length - 1];
    if (typeof from === "number" && typeof to === "number") {
      out.from = from;
      out.to = to;
    }
  }
  return out;
}

/** A Motion easing as a string: CSS for cubic beziers, Motion's name otherwise. */
function easingOf(ease: unknown): { value: string; kind: AdapterAnimation["easingKind"] } {
  if (typeof ease === "string") return { value: ease, kind: ease === "linear" ? "css" : "custom" };
  if (Array.isArray(ease) && ease.length === 4 && ease.every((n) => typeof n === "number"))
    return { value: `cubic-bezier(${ease.join(", ")})`, kind: "css" };
  if (Array.isArray(ease)) return { value: "per-keyframe", kind: "custom" };
  if (typeof ease === "function") return { value: "custom", kind: "custom" };
  return { value: "easeOut", kind: "custom" };
}

function isElement(value: unknown): value is Element {
  return (
    typeof value === "object" &&
    value !== null &&
    (value as { nodeType?: unknown }).nodeType === 1 &&
    typeof (value as { getAttribute?: unknown }).getAttribute === "function"
  );
}

function isRenderNode(value: unknown): value is RenderNodeLike {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as RenderNodeLike).latestValues === "object" &&
    (value as RenderNodeLike).latestValues !== null &&
    typeof (value as RenderNodeLike).render === "function"
  );
}

function isAnimation(value: unknown): value is Animation {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as Animation).cancel === "function" &&
    "effect" in (value as object)
  );
}

function round(n: number, digits = 3): number {
  const f = 10 ** digits;
  return Math.round(n * f) / f;
}

// ---------------------------------------------------------------------------------------------
// Sampling a value animation without side effects
// ---------------------------------------------------------------------------------------------

/** Motion's final keyframe rule (`getFinalKeyframe`). */
function finalKeyframe(options: Record<string, unknown>, speed: number): unknown {
  const keyframes = (options["keyframes"] as unknown[] | undefined) ?? [];
  const resolved = keyframes.filter((k) => k !== null);
  const repeat = num(options["repeat"]) ?? 0;
  const repeatType = (options["repeatType"] as string | undefined) ?? "loop";
  const useFirst = speed < 0 || (repeat && repeatType !== "loop" && repeat % 2 === 1);
  const index = useFirst ? 0 : resolved.length - 1;
  const final = options["finalKeyframe"];
  return !index || final === undefined ? resolved[index] : final;
}

/**
 * The value of a Motion value animation `local` ms after its local zero (delay included). Uses
 * `sampleTime` (Motion 15) or the animation's generators like Motion's own frame step
 * (13.5–14), never `sample()`, which calls `onUpdate`.
 */
export function sampleValue(a: ValueAnimationLike, local: number): unknown {
  if (typeof a.sampleTime === "function") return a.sampleTime(local);
  const options = a.options ?? {};
  const generator = a.generator;
  if (!generator) return undefined;
  const keyframes = (options["keyframes"] as unknown[] | undefined) ?? [];
  const t = local - (num(options["delay"]) ?? 0);
  if (t < 0) return keyframes[0];
  const total = a.totalDuration ?? Infinity;
  const isInertia = typeof options["type"] === "function" && options["type"].name === "inertia";
  if (t >= total && !isInertia) return finalKeyframe(options, a.speed ?? a.playbackSpeed ?? 1);
  const repeat = num(options["repeat"]) ?? 0;
  const repeatType = options["repeatType"];
  const repeatDelay = num(options["repeatDelay"]) ?? 0;
  const resolved = a.resolvedDuration ?? total;
  let elapsed = t;
  let frameGenerator = generator;
  if (repeat) {
    const progress = Math.min(t, total) / resolved;
    let iteration = Math.floor(progress);
    let iterationProgress = progress % 1;
    if (!iterationProgress && progress >= 1) iterationProgress = 1;
    if (iterationProgress === 1) iteration--;
    iteration = Math.min(iteration, repeat + 1);
    if (iteration % 2) {
      if (repeatType === "reverse") {
        iterationProgress = 1 - iterationProgress;
        if (repeatDelay) iterationProgress -= repeatDelay / resolved;
      } else if (repeatType === "mirror" && a.mirroredGenerator) {
        frameGenerator = a.mirroredGenerator;
      }
    }
    elapsed = Math.min(Math.max(iterationProgress, 0), 1) * resolved;
  }
  const value = frameGenerator.next(elapsed).value;
  return a.mixKeyframes && typeof value === "number" ? a.mixKeyframes(value) : value;
}

// ---------------------------------------------------------------------------------------------
// The adapter
// ---------------------------------------------------------------------------------------------

interface LayoutModel {
  /** Layout box after the change, page coordinates. */
  to: BoxLike;
  /** Offsets of the box edges at progress 0: [x.min, x.max, y.min, y.max]. */
  edges: [number, number, number, number];
  /** Rendered frames that followed the model, and frames that did not. */
  checked: number;
  failed: string | null;
}

interface Entry {
  uid: string;
  kind: "value" | "layout" | "native";
  animation: ValueAnimationLike;
  options: Record<string, unknown>;
  /** Motion value name (`x`, `backgroundColor`), `layout` for layout animations. */
  name: string;
  property: string;
  element: Element | null;
  node: RenderNodeLike | null;
  /** The Web Animation this entry plays on, when Motion made one for it alone. */
  waapi: Animation | null;
  /** Composed with the element's other transforms (Motion's transform group). */
  grouped: boolean;
  window: number;
  notifiedAt: number;
  startTime: number | null;
  /** Window in which MotionPR's native collector recorded it (its Web Animation was claimed). */
  claimedWindow: number;
  layout: LayoutModel | null;
  layoutId: string | null;
  notes: string[];
}

interface ReplayState {
  values: { node: RenderNodeLike; name: string; value: unknown; had: boolean }[];
  styles: { element: HTMLElement | SVGElement; transform: string; origin: string }[];
  drivers: DriverLike[];
}

function stateOf(a: ValueAnimationLike): PlayStateValue {
  switch (a.state) {
    case "running":
      return "running";
    case "paused":
      return "paused";
    case "finished":
      return "finished";
    case "idle":
      return "idle";
    default:
      return "pending";
  }
}

class MotionAdapter implements MotionprAdapter {
  readonly name = ADAPTER_ID;
  readonly protocol = PROTOCOL_VERSION;
  readonly supportedRange = SUPPORTED_MOTION_RANGE;
  readonly capabilities = CAPABILITIES;
  readonly #entries: Entry[] = [];
  readonly #byWaapi = new WeakMap<Animation, Entry>();
  /** Progress animations of layout animations (also reported as plain value animations). */
  readonly #layoutTracks = new WeakSet<object>();
  readonly #diagnostics = new Map<string, AdapterDiagnostic>();
  #counter = 0;
  #window = 0;
  #observed = 0;
  #pendingStarts = false;
  #sampled: Entry[] = [];
  #replay: ReplayState | null = null;
  #previous: ((record: MotionInspectRecord) => void) | undefined;
  #inspector: ((record: MotionInspectRecord) => void) | null = null;
  readonly #version: string | undefined;
  disposed = false;

  constructor(options: MotionInstrumentationOptions) {
    const v = options.version;
    this.#version = typeof v === "string" && /^\d+\.\d+/.test(v) ? v : undefined;
  }

  /** The version passed to `createMotionInstrumentation()`: Motion does not publish it. */
  get version(): string | undefined {
    return this.#version;
  }

  install(): void {
    const g = globalThis as Record<string, unknown>;
    const previous = g[INSPECT_GLOBAL];
    if (typeof previous === "function")
      this.#previous = previous as (record: MotionInspectRecord) => void;
    const inspector = (record: MotionInspectRecord) => {
      try {
        this.#previous?.(record);
      } finally {
        this.observe(record);
      }
    };
    this.#inspector = inspector;
    g[INSPECT_GLOBAL] = inspector;
  }

  #diagnose(code: string, message: string, level: AdapterDiagnostic["level"] = "warning"): void {
    if (!this.#diagnostics.has(code)) this.#diagnostics.set(code, { level, code, message });
  }

  diagnostics(): AdapterDiagnostic[] {
    const out = [...this.#diagnostics.values()];
    if (!this.#version)
      out.push({
        level: "info",
        code: "MOTION_VERSION_UNKNOWN",
        message:
          "Motion does not publish its version in the page: pass it to createMotionInstrumentation({ version }) (from motion/package.json). `motionpr doctor` checks the installed one.",
      });
    if (this.#observed === 0)
      out.push({
        level: "info",
        code: "MOTION_NOTHING_OBSERVED",
        message:
          "Motion has reported no animation yet. Motion reports its animations from version 13.5; with an older one, only those it hands to the Web Animations API are recorded.",
      });
    return out;
  }

  /** Receives one inspector record (never throws into Motion). */
  observe(record: MotionInspectRecord): void {
    if (this.disposed || this.#replay) return;
    try {
      if (!record || typeof record !== "object") return;
      if (record.kind === "animation-start") this.#onAnimation(record);
      else if (record.kind === "layout-animation-start") this.#onLayout(record);
    } catch (error) {
      this.#diagnose(
        "MOTION_OBSERVE_FAILED",
        `Could not read a Motion animation: ${String(error)}`,
      );
    }
  }

  #push(entry: Entry): void {
    this.#observed++;
    this.#entries.push(entry);
    if (entry.waapi) this.#byWaapi.set(entry.waapi, entry);
    if (this.#entries.length > MAX_ENTRIES) {
      // Forget the oldest entries of earlier windows.
      const keep = this.#entries.filter(
        (e, i) => e.window >= this.#window || i >= this.#entries.length - MAX_ENTRIES * 0.75,
      );
      this.#entries.splice(0, this.#entries.length, ...keep);
    }
    this.#scheduleStarts();
  }

  #onAnimation(record: MotionInspectRecord): void {
    const animation = record.animation as ValueAnimationLike | null;
    const options = record.options ?? {};
    if (!animation || typeof animation !== "object" || this.#layoutTracks.has(animation)) return;
    const nameValue = options["name"];
    const name = typeof nameValue === "string" && nameValue ? nameValue : null;
    const rawElement = options["element"];
    const owner = (options["motionValue"] as { owner?: unknown } | undefined)?.owner;
    const node = isRenderNode(rawElement) ? rawElement : isRenderNode(owner) ? owner : null;
    // An element, a render node's element, or (Motion 13.5–14 `animate()`) an effect subject's.
    const current = (rawElement as { current?: unknown } | null | undefined)?.current;
    const element = isElement(rawElement)
      ? rawElement
      : isElement(node?.current)
        ? node.current
        : isElement(current)
          ? current
          : null;
    // NativeAnimation (and `motion/mini`) keeps its Web Animation in `animation`; a value played
    // on WAAPI alone keeps it in `native`.
    const waapi = isAnimation(animation.animation)
      ? animation.animation
      : isAnimation(animation.native)
        ? animation.native
        : null;
    const kind: Entry["kind"] =
      typeof animation.sampleTime === "function" || animation.generator ? "value" : "native";
    if (kind === "native" && !waapi && !element) return;
    this.#push({
      uid: `m${++this.#counter}`,
      kind,
      animation,
      options,
      name: name ?? "value",
      property: name ? cssPropertyOf(name) : "value",
      element,
      node,
      waapi,
      grouped: animation.isTransform === true,
      window: this.#window,
      notifiedAt: performance.now(),
      startTime: num(animation.startTime) ?? null,
      claimedWindow: -1,
      layout: null,
      layoutId: null,
      notes: [],
    });
  }

  #onLayout(record: MotionInspectRecord): void {
    const animation = record.animation as ValueAnimationLike | null;
    const node = record.node as ProjectionNodeLike | null;
    if (!animation || typeof animation !== "object" || !node) return;
    // Its progress animation was reported a moment ago as a value animation without an element.
    this.#layoutTracks.add(animation);
    for (let i = this.#entries.length - 1; i >= 0; i--)
      if (this.#entries[i]!.animation === animation) {
        this.#entries.splice(i, 1);
        this.#observed--;
      }
    const element = isElement(node.instance) ? node.instance : null;
    const notes: string[] = [];
    const box = node.layout?.layoutBox;
    let edges: [number, number, number, number] | null = null;
    if (Array.isArray(node.animationEdges) && node.animationEdges.length === 4) {
      edges = node.animationEdges.slice(0, 4) as [number, number, number, number];
    } else if (box && node.targetDelta) {
      // Edges at progress 0 from the delta that maps the new box onto the old one.
      const d = node.targetDelta;
      const edge = (v: number, a: AxisDeltaLike) =>
        (v - a.originPoint) * (a.scale - 1) + a.translate;
      edges = [
        edge(box.x.min, d.x),
        edge(box.x.max, d.x),
        edge(box.y.min, d.y),
        edge(box.y.max, d.y),
      ];
    }
    const layout: LayoutModel | null =
      box && edges && edges.every(Number.isFinite)
        ? {
            to: { x: { ...box.x }, y: { ...box.y } },
            edges,
            checked: 0,
            failed: null,
          }
        : null;
    if (!layout) notes.push("The start and end boxes of this layout animation were not readable.");
    const layoutId = node.options?.layoutId;
    const entry: Entry = {
      uid: `m${++this.#counter}`,
      kind: "layout",
      animation,
      options: animation.options ?? {},
      name: "layout",
      property: "transform",
      element,
      node: null,
      waapi: null,
      grouped: false,
      window: this.#window,
      notifiedAt: performance.now(),
      startTime: num(animation.startTime) ?? null,
      claimedWindow: -1,
      layout,
      layoutId: typeof layoutId === "string" ? layoutId : null,
      notes,
    };
    this.#push(entry);
    if (layout && element) this.#checkLayout(entry, node);
  }

  /**
   * Checks on the next frames that the element is rendered where its start and end boxes put it
   * at the animation's progress. Layout animations that follow a curved path or move each edge
   * on its own spring (with velocity) are not a linear mix of the two boxes: they stay
   * metadata-only.
   */
  #checkLayout(entry: Entry, node: ProjectionNodeLike): void {
    const model = entry.layout!;
    const element = entry.element!;
    const check = () => {
      if (this.disposed || model.failed || model.checked >= LAYOUT_CHECK_FRAMES) return;
      try {
        if (node.edgeValues !== undefined && node.edgeValues !== null) {
          model.failed = "Its edges move on springs of their own, not between two boxes.";
          return;
        }
        const value =
          entry.animation.value ??
          (entry.options["motionValue"] as ValueAnimationLike["value"] | undefined);
        const progress = num(value?.get?.());
        if (progress === undefined || entry.animation.state !== "running") return;
        const expected = layoutTransform(model, progress / LAYOUT_PROGRESS);
        const actual = parseScaleTranslate(getComputedStyle(element).transform);
        if (!actual) {
          model.failed = "Its rendered transform includes more than a move and a scale.";
          return;
        }
        if (
          Math.abs(actual.tx - expected.tx) > 1 ||
          Math.abs(actual.ty - expected.ty) > 1 ||
          Math.abs(actual.sx - expected.sx) > 0.01 ||
          Math.abs(actual.sy - expected.sy) > 0.01
        ) {
          model.failed = "Its rendered frames did not follow its start and end boxes.";
          return;
        }
        model.checked++;
        if (model.checked < LAYOUT_CHECK_FRAMES) requestAnimationFrame(check);
      } catch {
        model.failed = "Its rendered frames could not be checked.";
      }
    };
    requestAnimationFrame(check);
  }

  /** Reads start times while animations run (Motion clears them once they finish). */
  #scheduleStarts(): void {
    if (this.#pendingStarts || typeof requestAnimationFrame !== "function") return;
    this.#pendingStarts = true;
    let frames = 0;
    const tick = () => {
      const missing = this.#readStarts();
      if (missing && ++frames < 30 && !this.disposed) requestAnimationFrame(tick);
      else this.#pendingStarts = false;
    };
    requestAnimationFrame(tick);
  }

  /** Fills in start times; returns true while some entry of this window has none yet. */
  #readStarts(): boolean {
    let missing = false;
    for (const e of this.#entries) {
      if (e.startTime !== null || e.window !== this.#window) continue;
      const start = num(e.animation.startTime);
      if (start !== undefined) e.startTime = start;
      else if (e.animation.state !== "finished") missing = true;
    }
    return missing;
  }

  beginWindow(): void {
    this.#readStarts();
    this.#window++;
    // Keep what may still run; forget what finished in earlier windows.
    for (let i = this.#entries.length - 1; i >= 0; i--) {
      const e = this.#entries[i]!;
      if (e.window < this.#window - 1 && !this.#running(e)) this.#entries.splice(i, 1);
    }
  }

  #running(e: Entry): boolean {
    const state = e.animation.state;
    return state === "running" || state === "paused";
  }

  #finite(e: Entry): boolean {
    const repeat = num(e.options["repeat"]) ?? 0;
    return Number.isFinite(repeat) && Number.isFinite(e.animation.totalDuration ?? 0);
  }

  isAnimating(): boolean {
    this.#readStarts();
    for (const e of this.#entries)
      if (e.kind !== "native" && e.animation.state === "running" && this.#finite(e)) return true;
    return false;
  }

  /** Entries of the current window, and those of earlier ones still running. */
  #current(): Entry[] {
    return this.#entries.filter((e) => e.window === this.#window || this.#running(e));
  }

  claims(animation: Animation): AdapterClaim | null {
    if (this.disposed) return null;
    const direct = this.#byWaapi.get(animation);
    if (direct) {
      direct.claimedWindow = this.#window;
      return this.#claim([direct]);
    }
    // A transform group: one Web Animation per element plays its composed transforms.
    const effect = animation.effect as KeyframeEffect | null;
    const target = effect?.target;
    if (!target) return null;
    let properties: Set<string>;
    try {
      properties = new Set(
        effect
          .getKeyframes()
          .flatMap((k) =>
            Object.keys(k).filter(
              (p) => !["offset", "computedOffset", "easing", "composite"].includes(p),
            ),
          )
          .map((p) => cssPropertyOf(p)),
      );
    } catch {
      return null;
    }
    const started = typeof animation.startTime === "number" ? animation.startTime : null;
    const members = this.#current().filter(
      (e) =>
        e.kind === "value" &&
        e.grouped &&
        e.element === target &&
        properties.has(e.property) &&
        (started === null || started >= e.notifiedAt - 50),
    );
    if (!members.length) return null;
    for (const m of members) m.claimedWindow = this.#window;
    return this.#claim(members);
  }

  #claim(members: Entry[]): AdapterClaim {
    const names = [...new Set(members.map((m) => m.name))].sort();
    const springs = members
      .map((m) => springOptions(m.options))
      .filter((s): s is AdapterSpring => s !== null);
    const distinct = new Set(springs.map((s) => describeSpring(s)));
    const spring = springs.length && distinct.size === 1 ? springs[0]! : null;
    const layoutId = members.find((m) => m.layoutId)?.layoutId;
    return {
      name: names.join(","),
      meta: {
        motionValues: names.join(","),
        ...(members.length > 1 ? { composed: true } : {}),
        ...(distinct.size > 1 ? { springs: distinct.size } : {}),
        ...(layoutId ? { layoutId } : {}),
      },
      provenance: { easing: "declared", duration: spring ? "inferred" : "declared" },
      ...(spring ? { spring } : {}),
    };
  }

  collect(): AdapterAnimation[] {
    this.#readStarts();
    const out: AdapterAnimation[] = [];
    const sampled: Entry[] = [];
    const parents = new Map<unknown, Set<Element>>();
    const current = this.#current().filter(
      (e) => e.kind !== "native" && e.claimedWindow !== this.#window,
    );
    for (const e of current) {
      const parent = e.animation.parent;
      if (!parent || !e.element) continue;
      const set = parents.get(parent) ?? new Set();
      set.add(e.element);
      parents.set(parent, set);
    }
    for (const e of current) {
      try {
        const record = this.#record(e, parents);
        out.push(record);
        if (record.samplable) sampled.push(e);
      } catch (error) {
        this.#diagnose(
          "MOTION_COLLECT_FAILED",
          `Could not record a Motion animation: ${String(error)}`,
        );
      }
    }
    this.#sampled = sampled;
    return out;
  }

  #record(e: Entry, parents: Map<unknown, Set<Element>>): AdapterAnimation {
    const a = e.animation;
    const o = e.options;
    const repeat = num(o["repeat"]) ?? (o["repeat"] === Infinity ? Infinity : 0);
    const iterations = repeat === Infinity ? Infinity : repeat + 1;
    const repeatType = typeof o["repeatType"] === "string" ? o["repeatType"] : "loop";
    const direction: PlaybackDirection =
      repeat && (repeatType === "reverse" || repeatType === "mirror") ? "alternate" : "normal";
    const duration = num(a.calculatedDuration) ?? null;
    const total = num(a.totalDuration);
    const spring = springOptions(o);
    const easing = spring
      ? { value: describeSpring(spring), kind: "custom" as const }
      : easingOf(a.plan?.base?.ease ?? o["ease"]);
    const samples = spring || e.kind === "layout" ? null : this.#easingSamples(e, duration);
    const notes = [...e.notes];
    const meta: Record<string, MetaValue> = { motionValue: e.name };
    if (repeat && repeatType !== "loop") meta["repeatType"] = repeatType;
    if (num(o["repeatDelay"])) meta["repeatDelay"] = num(o["repeatDelay"])!;
    if (e.layoutId) meta["layoutId"] = e.layoutId;
    if (repeatType === "mirror" && repeat)
      notes.push("repeatType mirror: alternate iterations run the easing forwards from the end.");
    let samplable = e.element !== null && e.startTime !== null && e.element.isConnected;
    if (e.kind === "layout") {
      const model = e.layout;
      if (!model) samplable = false;
      else if (model.failed) {
        samplable = false;
        notes.push(`${model.failed} Recorded with its timing and spring only.`);
      } else if (model.checked === 0) {
        samplable = false;
        notes.push(
          "No frame of this layout animation was observed; recorded with its timing and spring only.",
        );
      }
      meta["fromBox"] = model ? boxText(model, 0) : null;
      meta["toBox"] = model ? boxText(model, 1) : null;
    } else if (!e.node) {
      samplable = false;
      if (e.element) notes.push("Motion did not expose this element's render state; timing only.");
    }
    if (e.startTime === null)
      notes.push("Start time unknown: the animation finished before a frame of it was observed.");
    if (!e.element) notes.push("Target is not a DOM element; timing only.");
    const members = a.parent ? parents.get(a.parent) : undefined;
    const group = members && members.size > 1 ? `motion:${String(this.#groupId(a.parent))}` : null;
    const provenance: Record<string, ProvenanceValue> = {
      duration: spring && !resolveSpring(spring).durationBased ? "inferred" : "declared",
      delay: "declared",
      easing: "declared",
      startTime: e.startTime === null ? "unavailable" : "observed",
      iterations: "declared",
    };
    return {
      id: e.uid,
      name: e.name,
      target: e.element,
      ...(e.element ? {} : { objectKey: `value:${e.name}` }),
      startTime: e.startTime,
      duration,
      // Motion computes delays as -(elapsed - delay): read -0 as 0.
      delay: num(o["delay"]) || 0,
      iterations,
      activeDuration: total === undefined || !Number.isFinite(total) ? null : total,
      direction,
      playbackRate: num(a.speed) ?? num(a.playbackSpeed) ?? num(a.parent?.playbackSpeed) ?? 1,
      easing: { value: easing.value, ...(samples ? { samples } : {}) },
      easingKind: easing.kind ?? "custom",
      ...(samples ? { easingSamplesSource: "sampled" as const } : {}),
      properties: [e.property],
      playState: stateOf(a),
      group,
      type: "custom",
      driver: "javascript",
      provenance,
      timeline: "adapter",
      meta,
      notes,
      samplable,
      ...(spring ? { spring } : {}),
    };
  }

  /**
   * The easing curve of a tween between two numbers, read from Motion's own generator at 65
   * points of its first iteration. Null for other animations.
   */
  #easingSamples(e: Entry, duration: number | null): number[] | null {
    const keyframes = e.options["keyframes"];
    if (!Array.isArray(keyframes) || keyframes.length !== 2) return null;
    const [from, to] = keyframes as unknown[];
    if (typeof from !== "number" || typeof to !== "number" || from === to) return null;
    if (duration === null || !(duration > 0) || !Number.isFinite(duration)) return null;
    const delay = num(e.options["delay"]) ?? 0;
    const out: number[] = [];
    for (let i = 0; i <= 64; i++) {
      const v = sampleValue(e.animation, delay + (duration * i) / 64);
      if (typeof v !== "number" || !Number.isFinite(v)) return null;
      out.push(round((v - from) / (to - from), 6));
    }
    return out;
  }

  readonly #groupIds = new WeakMap<object, number>();
  #groupCounter = 0;
  #groupId(parent: unknown): number {
    const key = parent as object;
    let id = this.#groupIds.get(key);
    if (id === undefined) this.#groupIds.set(key, (id = ++this.#groupCounter));
    return id;
  }

  beginReplay(): void {
    const state: ReplayState = { values: [], styles: [], drivers: [] };
    const saved = new Set<string>();
    for (const e of this.#sampled) {
      if (e.kind === "layout" && e.element instanceof HTMLElement) {
        state.styles.push({
          element: e.element,
          transform: e.element.style.transform,
          origin: e.element.style.transformOrigin,
        });
      } else if (e.node) {
        const key = `${e.uid}`;
        if (saved.has(key)) continue;
        saved.add(key);
        state.values.push({
          node: e.node,
          name: e.name,
          value: e.node.latestValues[e.name],
          had: e.name in e.node.latestValues,
        });
      }
    }
    // Hold Motion's running frame loops, so frames show the replayed values.
    const stopped = new Set<DriverLike>();
    for (const e of this.#entries) {
      if (e.kind === "native" || e.animation.state !== "running") continue;
      const driver = e.animation.parent?.driver ?? e.animation.driver;
      if (!driver || stopped.has(driver) || typeof driver.stop !== "function") continue;
      try {
        driver.stop();
        stopped.add(driver);
        state.drivers.push(driver);
      } catch {
        // leave it running
      }
    }
    this.#replay = state;
  }

  seek(timeMs: number): void {
    if (!this.#replay) return;
    const dirty = new Set<RenderNodeLike>();
    for (const e of this.#sampled) {
      try {
        const rate = num(e.animation.speed) ?? num(e.animation.parent?.playbackSpeed) ?? 1;
        const local = (timeMs - e.startTime!) * rate;
        if (e.kind === "layout") {
          const progress = num(sampleValue(e.animation, local));
          const el = e.element;
          if (progress === undefined || !(el instanceof HTMLElement) || !e.layout) continue;
          const t = layoutTransform(e.layout, progress / LAYOUT_PROGRESS);
          el.style.transformOrigin = "50% 50% 0px";
          el.style.transform = `translate(${t.tx}px, ${t.ty}px) scale(${t.sx}, ${t.sy})`;
          continue;
        }
        const value = sampleValue(e.animation, local);
        if (value === undefined || !e.node) continue;
        e.node.latestValues[e.name] = value;
        dirty.add(e.node);
      } catch (error) {
        this.#diagnose(
          "MOTION_SEEK_FAILED",
          `Could not render a Motion animation: ${String(error)}`,
        );
      }
    }
    for (const node of dirty) {
      try {
        node.render();
      } catch (error) {
        this.#diagnose("MOTION_SEEK_FAILED", `Could not render a Motion element: ${String(error)}`);
      }
    }
  }

  endReplay(): void {
    const state = this.#replay;
    this.#replay = null;
    if (!state) return;
    const dirty = new Set<RenderNodeLike>();
    for (const s of state.values.reverse()) {
      if (s.had) s.node.latestValues[s.name] = s.value;
      else delete s.node.latestValues[s.name];
      dirty.add(s.node);
    }
    for (const node of dirty) {
      try {
        node.render();
      } catch (error) {
        this.#diagnose(
          "MOTION_RESTORE_FAILED",
          `Could not restore a Motion element after replay: ${String(error)}`,
          "error",
        );
      }
    }
    for (const s of state.styles) {
      s.element.style.transform = s.transform;
      s.element.style.transformOrigin = s.origin;
    }
    for (const driver of state.drivers) {
      try {
        driver.start();
      } catch (error) {
        this.#diagnose(
          "MOTION_RESTORE_FAILED",
          `Could not resume a Motion animation after replay: ${String(error)}`,
          "error",
        );
      }
    }
  }

  dispose(): void {
    if (this.disposed) return;
    if (this.#replay) this.endReplay();
    this.disposed = true;
    const g = globalThis as Record<string, unknown>;
    // Hand the hook back to the inspector that was there, unless another one replaced ours.
    if (g[INSPECT_GLOBAL] === this.#inspector) {
      if (this.#previous) g[INSPECT_GLOBAL] = this.#previous;
      else delete g[INSPECT_GLOBAL];
    }
    this.#entries.length = 0;
    this.#sampled = [];
  }
}

/** Translate and scale (origin at the centre) that render a layout box at `progress`. */
export function layoutTransform(
  model: Pick<LayoutModel, "to" | "edges">,
  progress: number,
): { tx: number; ty: number; sx: number; sy: number } {
  const { to, edges } = model;
  const k = 1 - progress;
  const xMin = to.x.min + edges[0] * k;
  const xMax = to.x.max + edges[1] * k;
  const yMin = to.y.min + edges[2] * k;
  const yMax = to.y.max + edges[3] * k;
  const width = to.x.max - to.x.min;
  const height = to.y.max - to.y.min;
  return {
    tx: round((xMin + xMax) / 2 - (to.x.min + to.x.max) / 2, 4),
    ty: round((yMin + yMax) / 2 - (to.y.min + to.y.max) / 2, 4),
    sx: width ? round((xMax - xMin) / width, 6) : 1,
    sy: height ? round((yMax - yMin) / height, 6) : 1,
  };
}

/** `x,y,width,height` of a layout box at progress 0 (start) or 1 (end), page coordinates. */
function boxText(model: LayoutModel, progress: number): string {
  const k = 1 - progress;
  const { to, edges } = model;
  const x = to.x.min + edges[0] * k;
  const y = to.y.min + edges[2] * k;
  const w = to.x.max + edges[1] * k - x;
  const h = to.y.max + edges[3] * k - y;
  return [x, y, w, h].map((n) => round(n, 1)).join(",");
}

/** Translate and scale of a computed transform without rotation or skew; null otherwise. */
function parseScaleTranslate(
  transform: string,
): { tx: number; ty: number; sx: number; sy: number } | null {
  if (!transform || transform === "none") return { tx: 0, ty: 0, sx: 1, sy: 1 };
  const m2 = /^matrix\(([^)]+)\)$/.exec(transform);
  const m3 = /^matrix3d\(([^)]+)\)$/.exec(transform);
  const v = (m2 ?? m3)?.[1]?.split(",").map(Number);
  if (!v || v.some((n) => !Number.isFinite(n))) return null;
  const [a, b, c, d, tx, ty] = m2
    ? (v as [number, number, number, number, number, number])
    : [v[0]!, v[1]!, v[4]!, v[5]!, v[12]!, v[13]!];
  if (Math.abs(b) > 1e-6 || Math.abs(c) > 1e-6) return null;
  return { tx, ty, sx: a, sy: d };
}

// ---------------------------------------------------------------------------------------------
// Public instrumentation
// ---------------------------------------------------------------------------------------------

export interface MotionInstrumentationOptions {
  /**
   * Motion's version, which Motion does not publish in the page:
   * `import { version } from "motion/package.json"`. Recorded in the capture's adapter table, so
   * a version outside the tested range is reported.
   */
  version?: string;
  /** Instrument even without a MotionPR agent in the page (tests, debugging). */
  force?: boolean;
}

export interface MotionInstrumentation {
  /** True when MotionPR is capturing this page and Motion is observed. */
  readonly active: boolean;
  /** Adapter health: errors swallowed while observing, replaying or restoring. */
  getDiagnostics(): AdapterDiagnostic[];
  /**
   * Stops observing, gives `globalThis.__MOTION_INSPECT__` back to the inspector that was there
   * before, and unregisters from MotionPR. Never stops or reverts animations.
   */
  dispose(): void;
}

function agent(): {
  registerAdapter(a: MotionprAdapter): void;
  unregisterAdapter?(a: MotionprAdapter): void;
} | null {
  if (typeof window === "undefined") return null;
  return (
    (
      window as unknown as Record<string, { registerAdapter(a: MotionprAdapter): void } | undefined>
    )[AGENT_GLOBAL] ?? null
  );
}

const INACTIVE: MotionInstrumentation = Object.freeze({
  active: false,
  getDiagnostics: () => [],
  dispose: () => undefined,
});

let shared: MotionAdapter | null = null;
let refs = 0;

/**
 * Starts observing Motion for MotionPR. Call it once, as early as possible (before Motion's
 * first animation): Motion reports each animation as it starts.
 *
 * @example
 * import { version } from "motion/package.json";
 * import { createMotionInstrumentation } from "@erenthedeveloper0/motionpr/motion";
 *
 * createMotionInstrumentation({ version });
 */
export function createMotionInstrumentation(
  options: MotionInstrumentationOptions = {},
): MotionInstrumentation {
  const page = agent();
  if (!page && !options.force) return INACTIVE;
  if (!shared || shared.disposed) {
    shared = new MotionAdapter(options);
    shared.install();
    refs = 0;
    page?.registerAdapter(shared);
  }
  const adapter = shared;
  refs++;
  let disposed = false;
  const live = () => !disposed && !adapter.disposed;
  return {
    get active() {
      return live();
    },
    getDiagnostics: () => (live() ? adapter.diagnostics() : []),
    dispose() {
      if (disposed) return;
      disposed = true;
      if (--refs > 0) return;
      adapter.dispose();
      agent()?.unregisterAdapter?.(adapter);
      if (shared === adapter) shared = null;
    },
  };
}

export default createMotionInstrumentation;
