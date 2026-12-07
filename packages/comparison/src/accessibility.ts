/**
 * Motion accessibility audit: what still moves when the page is captured with
 * `prefers-reduced-motion: reduce`, checked against what reduced motion should take away. Large
 * translations, zoom, scroll-linked motion (parallax) and smooth scrolling fall under WCAG 2.3.3
 * Animation from Interactions; motion that plays on its own for more than five seconds under
 * 2.2.2 Pause, Stop, Hide. The full-motion capture of the same run, when there is one, tells
 * whether reduced motion changed anything.
 */
import {
  ACCESSIBILITY_RULES,
  ACCESSIBILITY_WCAG,
  accessibilityCounts,
  accessibilityStatus,
  scenarioPatterns,
  type AccessibilityFinding,
  type AccessibilityResult,
  type AccessibilityRule,
  type AccessibilitySeverity,
  type AnimationRecord,
  type CaptureBundle,
  type Checkpoint,
  type FrameSample,
  type ResolvedAccessibility,
  type ScenarioResult,
  type ScrollMotionRecord,
} from "@motionpr/core";

/** Movement below these is noise (sub-pixel layout, rounding), never a finding. */
const NOISE_PX = 2;
const NOISE_SCALE = 0.02;
/** A scroller that reaches its position within this long jumped; it did not scroll smoothly. */
const SMOOTH_MIN_MS = 50;

/** Properties whose animation moves, resizes or blinks what is on screen (WCAG 2.2.2). */
const MOVING_PROPERTY =
  /^(?:transform|translate|rotate|scale|offset-.+|top|right|bottom|left|inset(?:-.+)?|margin(?:-.+)?|(?:min-|max-)?(?:width|height)|opacity|visibility|background-position(?:-[xy])?|clip-path|stroke-dash(?:array|offset)|attr:.+)$/;
const TRANSFORM_FAMILY = new Set(["transform", "translate", "rotate", "scale"]);

interface Point {
  x: number;
  y: number;
}

interface Measured {
  /** Furthest from the first sample's position, px; null when not measurable. */
  distance: number | null;
  /** Fastest movement between samples, px/s; null when not measurable. */
  speed: number | null;
  /** 1 − smallest/largest scale; null without scale values. */
  scaleChange: number | null;
  scaleFrom: number | null;
  scaleTo: number | null;
  /** Opacity or visibility changes (blinking). */
  blinks: boolean;
}

function cssProperty(name: string): string {
  if (name.startsWith("--")) return name;
  return name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
}

/** `10px 20px` (computed `translate`) → {x, y}; null for `none`-less forms it cannot read. */
function parseTranslate(value: string): Point | null {
  if (value === "none") return { x: 0, y: 0 };
  const parts = value.trim().split(/\s+/);
  const nums = parts.map((p) => (/^-?[\d.]+(?:e-?\d+)?px$/.test(p) ? Number.parseFloat(p) : NaN));
  if (!nums.length || nums.some((n) => !Number.isFinite(n))) return null;
  return { x: nums[0]!, y: nums[1] ?? 0 };
}

/** `0.5` or `0.5 0.8` (computed `scale`) → the larger factor; null when it cannot read it. */
function parseScale(value: string): number | null {
  if (value === "none") return 1;
  const nums = value
    .trim()
    .split(/\s+/)
    .map((p) => (p.endsWith("%") ? Number.parseFloat(p) / 100 : Number(p)));
  if (!nums.length || nums.some((n) => !Number.isFinite(n))) return null;
  return Math.max(...nums.slice(0, 2).map(Math.abs));
}

/** Translation of one sample from `transform` and `translate`; null when not readable. */
function translationOf(sample: FrameSample, props: ReadonlySet<string>): Point | null {
  let x = 0;
  let y = 0;
  if (props.has("transform")) {
    if (sample.numeric.translateX === undefined) return null;
    x += sample.numeric.translateX;
    y += sample.numeric.translateY ?? 0;
  }
  if (props.has("translate")) {
    const t = sample.values["translate"];
    const p = t === undefined ? null : parseTranslate(t);
    if (!p) return null;
    x += p.x;
    y += p.y;
  }
  return { x, y };
}

function scaleOf(sample: FrameSample, props: ReadonlySet<string>): number | null {
  let s: number | null = null;
  if (props.has("transform") && sample.numeric.scaleX !== undefined)
    s = Math.max(Math.abs(sample.numeric.scaleX), Math.abs(sample.numeric.scaleY ?? 1));
  if (props.has("scale")) {
    const v = sample.values["scale"];
    const p = v === undefined ? null : parseScale(v);
    if (p !== null) s = (s ?? 1) * p;
  }
  return s;
}

function center(sample: FrameSample): Point | null {
  const b = sample.box;
  return b ? { x: b.x + b.width / 2, y: b.y + b.height / 2 } : null;
}

/**
 * How far, how fast and how much in scale an animation moves its element, from its replayed
 * samples. Animations of `transform` and `translate` only are measured by their translation (not
 * the box, which a scale around a corner also moves); others by the centre of the element's box.
 */
export function measureMotion(record: AnimationRecord): Measured {
  const props = new Set(record.properties.map((t) => cssProperty(t.property)));
  const samples = [...record.samples].sort((a, b) => a.windowTime - b.windowTime);
  const transformOnly = [...props].every((p) => TRANSFORM_FAMILY.has(p) || p === "opacity");
  let path: (Point | null)[] = samples.map((s) =>
    transformOnly && (props.has("transform") || props.has("translate"))
      ? translationOf(s, props)
      : null,
  );
  if (!path.length || path.some((p) => p === null)) path = samples.map(center);
  const points = path.filter((p): p is Point => p !== null);
  let distance: number | null = null;
  let speed: number | null = null;
  if (points.length >= 2 && points.length === samples.length) {
    const origin = points[0]!;
    distance = 0;
    speed = 0;
    for (let i = 1; i < points.length; i++) {
      distance = Math.max(distance, Math.hypot(points[i]!.x - origin.x, points[i]!.y - origin.y));
      const dt = samples[i]!.windowTime - samples[i - 1]!.windowTime;
      const step = Math.hypot(points[i]!.x - points[i - 1]!.x, points[i]!.y - points[i - 1]!.y);
      if (dt >= 1) speed = Math.max(speed, (step / dt) * 1000);
    }
  }
  const scales = samples.map((s) => scaleOf(s, props)).filter((s): s is number => s !== null);
  let scaleChange: number | null = null;
  if (scales.length >= 2) {
    const max = Math.max(...scales);
    scaleChange = max > 0 ? 1 - Math.min(...scales) / max : 0;
  }
  const opacity = samples.map((s) => s.numeric.opacity).filter((o) => o !== undefined);
  const visibility = new Set(samples.map((s) => s.values["visibility"]).filter(Boolean));
  const blinks =
    (opacity.length >= 2 && Math.max(...opacity) - Math.min(...opacity) > 0.05) ||
    visibility.size > 1;
  return {
    distance: distance === null ? null : round(distance, 1),
    speed: speed === null ? null : Math.round(speed),
    scaleChange: scaleChange === null ? null : round(scaleChange, 3),
    scaleFrom: scales.length ? round(scales[0]!, 3) : null,
    scaleTo: scales.length ? round(scales.at(-1)!, 3) : null,
    blinks,
  };
}

function scrollLinked(record: AnimationRecord): boolean {
  return (
    record.scrollLink !== undefined ||
    record.timeline === "scroll" ||
    record.timeline === "view" ||
    record.progressTrace.length > 0
  );
}

/** Properties whose recorded values change (a property recorded at one value does not move). */
function changingProperties(record: AnimationRecord): string[] {
  return record.properties
    .filter((t) => {
      const known = [t.from, t.to, ...t.keyframes.map((k) => k.value)].filter(
        (v): v is string => v !== null,
      );
      return known.length < 2 || new Set(known).size > 1;
    })
    .map((t) => cssProperty(t.property));
}

/** Whether the motion began without the scenario's interaction: on load, or before it. */
function startedOnItsOwn(checkpoint: Checkpoint, record: AnimationRecord): boolean {
  if (checkpoint.window.origin !== "trigger") return true;
  return record.startTime !== null && record.startTime < -1;
}

/** ms the motion plays on screen; null when it repeats forever or is not time-based. */
function playTime(record: AnimationRecord): number | null {
  const { activeDuration, playbackRate, iterations } = record.timing;
  if (iterations === "infinite" || activeDuration === null) return null;
  return activeDuration / Math.abs(playbackRate || 1);
}

function round(value: number, digits = 0): number {
  const f = 10 ** digits;
  return Math.round(value * f) / f;
}

function px(value: number): string {
  return `${round(value, value < 10 ? 1 : 0)}px`;
}

function percent(fraction: number): string {
  return `${round(fraction * 100, fraction < 0.1 ? 1 : 0)}%`;
}

function times(scale: number): string {
  return `${round(scale, 2)}×`;
}

function matcher(patterns: readonly string[]): (value: string) => boolean {
  const res = scenarioPatterns(patterns);
  return (value) => res.some((re) => re.test(value));
}

/** Scroll movement of a scroller: distance, duration of the movement, peak speed, smoothing. */
export function measureScroll(record: ScrollMotionRecord): {
  distance: number;
  duration: number;
  speed: number;
  smooth: boolean;
} | null {
  const s = record.samples;
  let first = -1;
  let last = -1;
  for (let i = 1; i < s.length; i++) {
    if (Math.abs(s[i]!.animatedScroll - s[i - 1]!.animatedScroll) > 0.5) {
      if (first === -1) first = i - 1;
      last = i;
    }
  }
  if (first === -1) return null;
  const start = s[first]!.animatedScroll;
  let distance = 0;
  let speed = 0;
  let positions = 0;
  for (let i = first + 1; i <= last; i++) {
    distance = Math.max(distance, Math.abs(s[i]!.animatedScroll - start));
    const dt = s[i]!.time - s[i - 1]!.time;
    const step = Math.abs(s[i]!.animatedScroll - s[i - 1]!.animatedScroll);
    if (step > 0.5) positions++;
    if (dt >= 1) speed = Math.max(speed, (step / dt) * 1000);
  }
  const duration = s[last]!.time - s[first]!.time;
  // Lenis smooths when what it renders trails where it is heading, or says so itself. Native
  // scrolling is smooth when the page asked for it (`scroll-behavior: smooth`) and the position
  // passed through several frames on its way.
  const smooth =
    record.source === "lenis"
      ? s.some(
          (p) => p.isScrolling === "smooth" || Math.abs(p.targetScroll - p.animatedScroll) > 1,
        ) && positions >= 2
      : record.config["scrollBehavior"] === "smooth" && positions >= 3 && duration >= SMOOTH_MIN_MS;
  return { distance: round(distance), duration: round(duration), speed: Math.round(speed), smooth };
}

interface Draft {
  rule: AccessibilityRule;
  scenario: ScenarioResult;
  checkpoint: Checkpoint;
  element: string;
  selector?: string;
  label?: string;
  records: AnimationRecord[];
  scroll?: ScrollMotionRecord;
  properties: Set<string>;
  distance: number | null;
  speed: number | null;
  scrollRate: number | null;
  scaleChange: number | null;
  scaleFrom: number | null;
  scaleTo: number | null;
  duration: number | null;
  iterations?: number | "infinite";
  time?: number;
  moved: boolean;
}

function maxOf(a: number | null, b: number | null): number | null {
  if (a === null) return b;
  if (b === null) return a;
  return Math.max(a, b);
}

export interface AuditOptions {
  /** The capture made with `prefers-reduced-motion: reduce`. */
  reduced: CaptureBundle;
  /** The full-motion capture of the same run, to tell what reduced motion changed; null without. */
  full: CaptureBundle | null;
  config: ResolvedAccessibility;
}

/**
 * Audits a reduced-motion capture. Every rule not turned `off` is checked; findings are grouped
 * per rule, checkpoint and element (one element moved by several animations is one finding).
 */
export function auditReducedMotion(options: AuditOptions): AccessibilityResult {
  const { reduced, full, config } = options;
  const rules = ACCESSIBILITY_RULES.filter((r) => config.severity[r] !== "off");
  const enabled = new Set<AccessibilityRule>(rules);
  const severity = (rule: AccessibilityRule): AccessibilitySeverity => {
    const s = config.severity[rule] ?? "warning";
    return s === "off" ? "info" : s;
  };
  const ignoredScenario = matcher(config.ignore.scenarios);
  const ignoredElement = matcher(config.ignore.elements);

  const fullRecords = new Map<string, AnimationRecord>();
  const fullScroll = new Map<string, ScrollMotionRecord>();
  const fullCheckpoints = new Set<string>();
  let fullAnimations: number | null = full ? 0 : null;
  const audited = new Set<string>();
  const drafts = new Map<string, Draft>();
  const checked = { scenarios: 0, checkpoints: 0, animations: 0, scrollers: 0 };
  const failedScenarios: string[] = [];

  for (const scenario of reduced.scenarios) {
    if (ignoredScenario(scenario.id)) continue;
    if (scenario.status === "failed") {
      failedScenarios.push(scenario.key);
      continue;
    }
    audited.add(scenario.key);
    checked.scenarios++;
    for (const checkpoint of scenario.checkpoints) {
      checked.checkpoints++;
      const add = (draft: Omit<Draft, "properties" | "records"> & { record?: AnimationRecord }) => {
        const key = `${draft.rule}\u0000${scenario.key}\u0000${checkpoint.label}\u0000${draft.element}`;
        const { record, ...rest } = draft;
        const existing = drafts.get(key);
        const props = record ? changingProperties(record) : [];
        if (!existing) {
          drafts.set(key, {
            ...rest,
            records: record ? [record] : [],
            properties: new Set(props),
          });
          return;
        }
        if (record) existing.records.push(record);
        for (const p of props) existing.properties.add(p);
        existing.distance = maxOf(existing.distance, rest.distance);
        existing.speed = maxOf(existing.speed, rest.speed);
        existing.scrollRate = maxOf(existing.scrollRate, rest.scrollRate);
        if ((rest.scaleChange ?? -1) > (existing.scaleChange ?? -1)) {
          existing.scaleChange = rest.scaleChange;
          existing.scaleFrom = rest.scaleFrom;
          existing.scaleTo = rest.scaleTo;
        }
        existing.duration =
          existing.duration === null || rest.duration === null
            ? null
            : Math.max(existing.duration, rest.duration);
        if (rest.iterations === "infinite") existing.iterations = "infinite";
        if (rest.time !== undefined)
          existing.time = Math.min(existing.time ?? rest.time, rest.time);
        existing.moved ||= rest.moved;
      };

      for (const record of checkpoint.animations) {
        if (record.element.method === "adapter" || ignoredElement(record.element.key)) continue;
        checked.animations++;
        const m = measureMotion(record);
        const moves = (m.distance ?? 0) > NOISE_PX || (m.scaleChange ?? 0) > NOISE_SCALE;
        const changing = changingProperties(record).filter((p) => MOVING_PROPERTY.test(p));
        const base = {
          scenario,
          checkpoint,
          element: record.element.key,
          selector: record.element.selector,
          ...(record.element.label ? { label: record.element.label } : {}),
          record,
          distance: m.distance,
          speed: m.speed,
          scrollRate: null as number | null,
          scaleChange: m.scaleChange,
          scaleFrom: m.scaleFrom,
          scaleTo: m.scaleTo,
          duration: playTime(record),
          iterations: record.timing.iterations,
          ...(record.startTime !== null ? { time: round(record.startTime, 1) } : {}),
          moved: moves,
        };

        if (scrollLinked(record)) {
          // Replayed samples show how far it moves; without them (CSS scroll timelines are
          // recorded as metadata only) a transform that changes is enough to name it.
          const measured = record.samples.length > 0;
          const transforms = changing.some((p) => !["opacity", "visibility"].includes(p));
          if (enabled.has("scroll-linked") && (measured ? moves : transforms)) {
            const link = record.scrollLink;
            const span = link ? Math.abs(link.end - link.start) : 0;
            add({
              ...base,
              rule: "scroll-linked",
              speed: null,
              duration: null,
              scrollRate: span > 0 && m.distance !== null ? round(m.distance / span, 3) : null,
            });
          }
          continue;
        }

        const plays = playTime(record);
        const loops =
          record.timing.iterations === "infinite" ||
          (plays !== null && plays > config.maxLoopDuration);
        if (
          enabled.has("autoplay-loop") &&
          loops &&
          startedOnItsOwn(checkpoint, record) &&
          (record.samples.length ? moves || m.blinks : changing.length > 0)
        ) {
          add({ ...base, rule: "autoplay-loop" });
          continue;
        }
        if (enabled.has("large-translation") && (m.distance ?? 0) > config.maxDistance)
          add({ ...base, rule: "large-translation" });
        if (enabled.has("zoom") && (m.scaleChange ?? 0) > config.maxScaleChange)
          add({ ...base, rule: "zoom" });
      }

      for (const scroll of checkpoint.scrollMotion) {
        const element = scroll.wrapper?.key ?? "window";
        if (ignoredElement(element)) continue;
        const m = measureScroll(scroll);
        if (!m) continue;
        checked.scrollers++;
        if (!enabled.has("smooth-scroll") || !m.smooth || m.distance <= NOISE_PX) continue;
        add({
          rule: "smooth-scroll",
          scenario,
          checkpoint,
          element,
          ...(scroll.wrapper ? { selector: scroll.wrapper.selector } : {}),
          ...(scroll.wrapper?.label ? { label: scroll.wrapper.label } : {}),
          scroll,
          distance: m.distance,
          speed: m.speed,
          scrollRate: null,
          scaleChange: null,
          scaleFrom: null,
          scaleTo: null,
          duration: m.duration,
          moved: true,
        });
      }
    }
  }

  if (full) {
    for (const scenario of full.scenarios) {
      if (!audited.has(scenario.key)) continue;
      for (const checkpoint of scenario.checkpoints) {
        fullCheckpoints.add(`${scenario.key}\u0000${checkpoint.label}`);
        for (const record of checkpoint.animations) {
          if (record.element.method === "adapter" || ignoredElement(record.element.key)) continue;
          fullAnimations = (fullAnimations ?? 0) + 1;
          fullRecords.set(`${scenario.key}\u0000${checkpoint.label}\u0000${record.id}`, record);
        }
        for (const scroll of checkpoint.scrollMotion)
          fullScroll.set(`${scenario.key}\u0000${checkpoint.label}\u0000${scroll.id}`, scroll);
      }
    }
  }

  const order = new Map(reduced.scenarios.map((s, i) => [s.key, i]));
  const findings = [...drafts.values()]
    .sort(
      (a, b) =>
        order.get(a.scenario.key)! - order.get(b.scenario.key)! ||
        a.checkpoint.index - b.checkpoint.index ||
        ACCESSIBILITY_RULES.indexOf(a.rule) - ACCESSIBILITY_RULES.indexOf(b.rule) ||
        a.element.localeCompare(b.element),
    )
    .map((d) =>
      finding(
        d,
        severity(d.rule),
        config,
        // A checkpoint only the reduced-motion capture has (its page-load one) has no counterpart.
        full && fullCheckpoints.has(`${d.scenario.key}\u0000${d.checkpoint.label}`)
          ? counterpart(d, fullRecords, fullScroll)
          : null,
      ),
    );

  return {
    status: accessibilityStatus(findings, config.failOn),
    failOn: config.failOn,
    rules: [...rules],
    thresholds: {
      maxDistance: config.maxDistance,
      maxScaleChange: config.maxScaleChange,
      maxLoopDuration: config.maxLoopDuration,
    },
    checked: { ...checked, fullMotionAnimations: fullAnimations },
    failedScenarios,
    counts: accessibilityCounts(findings),
    findings,
  };
}

/** The same motion in the full-motion capture, measured like the finding. */
function counterpart(
  d: Draft,
  records: ReadonlyMap<string, AnimationRecord>,
  scrolls: ReadonlyMap<string, ScrollMotionRecord>,
): NonNullable<AccessibilityFinding["fullMotion"]> {
  const prefix = `${d.scenario.key}\u0000${d.checkpoint.label}\u0000`;
  if (d.scroll) {
    const other = scrolls.get(prefix + d.scroll.id);
    const m = other ? measureScroll(other) : null;
    if (!m) return { status: "absent", distance: null };
    const same = m.smooth && Math.abs(m.distance - (d.distance ?? 0)) <= 1;
    return { status: same ? "unchanged" : "changed", distance: m.distance };
  }
  const others = d.records
    .map((r) => records.get(prefix + r.id))
    .filter((r): r is AnimationRecord => r !== undefined);
  if (!others.length) return { status: "absent", distance: null };
  let distance: number | null = null;
  let scaleChange: number | null = null;
  let infinite = false;
  let duration: number | null = 0;
  for (const r of others) {
    const m = measureMotion(r);
    distance = maxOf(distance, m.distance);
    scaleChange = maxOf(scaleChange, m.scaleChange);
    if (r.timing.iterations === "infinite") infinite = true;
    const t = playTime(r);
    duration = duration === null || t === null ? null : Math.max(duration, t);
  }
  const close = (a: number | null, b: number | null, tolerance: number) =>
    a === null || b === null ? a === b : Math.abs(a - b) <= tolerance;
  const same =
    close(distance, d.distance, 1) &&
    close(scaleChange, d.scaleChange, 0.01) &&
    (d.rule !== "autoplay-loop" ||
      (infinite === (d.iterations === "infinite") && close(duration, d.duration, 1)));
  return {
    status: same ? "unchanged" : "changed",
    distance,
    ...(scaleChange !== null ? { scaleChange } : {}),
  };
}

function finding(
  d: Draft,
  severity: AccessibilitySeverity,
  config: ResolvedAccessibility,
  fullMotion: AccessibilityFinding["fullMotion"],
): AccessibilityFinding {
  const wcag = ACCESSIBILITY_WCAG[d.rule];
  const who = d.element === "window" ? "The page" : d.element;
  const fullNote = (metric: "distance" | "scale"): string => {
    if (!fullMotion) return "";
    if (fullMotion.status === "unchanged") return "; prefers-reduced-motion changes nothing here";
    if (fullMotion.status === "absent") return "; the full-motion capture did not record it";
    if (metric === "scale" && fullMotion.scaleChange != null)
      return `; ${percent(fullMotion.scaleChange)} with full motion`;
    return fullMotion.distance !== null ? `; ${px(fullMotion.distance)} with full motion` : "";
  };
  const speed = d.speed ? ` at up to ${d.speed}px/s` : "";
  let value: string;
  let allowed: string;
  let message: string;
  switch (d.rule) {
    case "large-translation":
      value = `moves ${px(d.distance ?? 0)}${speed}`;
      allowed = `at most ${px(config.maxDistance)}`;
      message = `${who} still moves ${px(d.distance ?? 0)}${speed} with reduced motion${fullNote("distance")}. Motion an interaction starts must be possible to turn off (WCAG ${wcag.id} ${wcag.name}): under prefers-reduced-motion: reduce, move it at most ${px(config.maxDistance)} or fade it instead.`;
      break;
    case "zoom": {
      const range =
        d.scaleFrom !== null && d.scaleTo !== null && d.scaleFrom !== d.scaleTo
          ? `${times(d.scaleFrom)} → ${times(d.scaleTo)}, `
          : "";
      value = `scales ${range}${percent(d.scaleChange ?? 0)} change`;
      allowed = `at most ${percent(config.maxScaleChange)}`;
      message = `${who} still zooms (${range}${percent(d.scaleChange ?? 0)} change in scale) with reduced motion${fullNote("scale")}. Zooming is a common trigger of motion sickness (WCAG ${wcag.id} ${wcag.name}): under prefers-reduced-motion: reduce, keep scale changes within ${percent(config.maxScaleChange)} or fade instead.`;
      break;
    }
    case "scroll-linked": {
      const how =
        d.distance !== null && d.distance > NOISE_PX
          ? `moves ${px(d.distance)} as the page scrolls${d.scrollRate !== null ? ` (${d.scrollRate}px per px scrolled)` : ""}`
          : d.scaleChange !== null && d.scaleChange > NOISE_SCALE
            ? `zooms ${percent(d.scaleChange)} as the page scrolls`
            : "moves as the page scrolls";
      value = how;
      allowed = "no scroll-linked motion";
      message = `${who} still ${how} with reduced motion${fullNote("distance")}. Parallax and other scroll-linked motion should stop under prefers-reduced-motion: reduce (WCAG ${wcag.id} ${wcag.name}).`;
      break;
    }
    case "smooth-scroll":
      value = `scrolls ${px(d.distance ?? 0)} over ${d.duration ?? 0}ms${speed}`;
      allowed = "an instant jump";
      message = `${who} still scrolls smoothly with reduced motion: ${px(d.distance ?? 0)} over ${d.duration ?? 0}ms${speed}${fullNote("distance")}. Under prefers-reduced-motion: reduce, jump to the target instead (scroll-behavior: auto, or turn the smooth-scroll library's smoothing off) (WCAG ${wcag.id} ${wcag.name}).`;
      break;
    case "autoplay-loop": {
      const how =
        d.iterations === "infinite" ? "repeats forever" : `plays for ${round(d.duration ?? 0)}ms`;
      const moving = d.moved && d.distance !== null && d.distance > NOISE_PX;
      value = `${how}${moving ? `, moving ${px(d.distance!)}` : ""}`;
      allowed = `a way to pause it, or at most ${round(config.maxLoopDuration)}ms`;
      message = `${who} ${how} on its own with reduced motion${moving ? `, moving ${px(d.distance!)}` : ""}${fullNote("distance")}. Motion that starts by itself and lasts more than five seconds needs a way to pause, stop or hide it (WCAG ${wcag.id} ${wcag.name}); under prefers-reduced-motion: reduce, stop the loop.`;
      break;
    }
  }
  return {
    rule: d.rule,
    severity,
    wcag: wcag.id,
    scenario: d.scenario.key,
    checkpoint: d.checkpoint.label,
    element: d.element,
    ...(d.selector ? { selector: d.selector } : {}),
    ...(d.label ? { label: d.label } : {}),
    animations: d.records.map((r) => r.id),
    ...(d.scroll ? { scroll: d.scroll.id } : {}),
    properties: [...d.properties].sort(),
    distance: d.distance,
    speed: d.speed,
    ...(d.rule === "scroll-linked" ? { scrollRate: d.scrollRate } : {}),
    ...(d.scaleChange !== null ? { scaleChange: d.scaleChange } : {}),
    duration: d.duration,
    ...(d.iterations !== undefined && d.rule === "autoplay-loop"
      ? { iterations: d.iterations }
      : {}),
    ...(d.time !== undefined ? { time: d.time } : {}),
    fullMotion,
    value,
    allowed,
    message,
  };
}

/** Exit code contribution of the audit: 1 when it failed (a finding reached `failOn`), else 0. */
export function accessibilityExitCode(result: AccessibilityResult | null | undefined): 0 | 1 {
  return result?.status === "failed" ? 1 : 0;
}
