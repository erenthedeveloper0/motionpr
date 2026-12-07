import type {
  ComparisonConfig,
  ScrollComparison,
  ScrollMetrics,
  ScrollMotionRecord,
  ScrollSample,
  Severity,
} from "@motionpr/core";
import { finalizeChanges, magnitudeSeverity, type ChangeDraft } from "./severity.ts";

/**
 * Scroll motion is compared through metrics derived from the rendered position over time, not
 * through animation rules: a scroller has no declared duration or easing, only a path. Times are
 * normalized to the movement itself, so a scroll that starts one frame later (browser scheduling)
 * does not register as a change; curves are compared in normalized progress (0..1 of distance),
 * from the first progress both scrolls were observed at (see curveDeviation).
 */
export const CURVE_POINTS = 33;
const MOVE_EPSILON = 0.01;
/** Position changes below this (px) are not direction changes; filters sub-pixel jitter. */
const DIRECTION_EPSILON = 0.5;
/**
 * A scroller has settled once it stays this close (px) to where it stopped. Engines approach
 * their target ever more slowly and end with a snap whose distance is theirs to choose: Lenis
 * snapped when the rounded positions matched up to 1.3.27 and snaps within 0.05 px since 1.3.28,
 * so the same scroll moved on for ~23 frames (≈ 380 ms at `lerp: 0.1`) by fractions of a pixel
 * and read as settling 384 ms later, with a different easing curve. The last half pixel is not
 * visible movement at the capture's scale.
 */
export const SETTLE_DISTANCE_PX = 0.5;

/** Median interval (ms) between consecutive samples from `from` to `to`; null for fewer than 2. */
function frameInterval(samples: readonly ScrollSample[], from: number, to: number): number | null {
  const dts: number[] = [];
  for (let i = from + 1; i <= to; i++) dts.push(samples[i]!.time - samples[i - 1]!.time);
  if (!dts.length) return null;
  return dts.sort((a, b) => a - b)[Math.floor(dts.length / 2)]!;
}

/** Where a scroller's movement begins and ends in its samples; null when it did not move. */
interface Movement {
  /** The rest sample before the first move, the last sample that moved, the settled sample. */
  first: number;
  lastMoved: number;
  last: number;
  start: number;
  end: number;
  /** Rest sample's time (the interaction, when one started the scroll) and settled time. */
  t0: number;
  t1: number;
  /** Where the progress curve begins and its length (ms), on the movement's clock. */
  curveStart: number;
  span: number;
  /** The rest sample, then the moving ones on the movement's clock (see onEngineClock). */
  moving: ScrollSample[];
  /** Every sample, on the movement's clock from the first new position on. */
  timed: readonly ScrollSample[];
}

/**
 * The samples with a movement's timing on the engine's clock, when every sample from the first new
 * position on carries the engine's time and it advances with every new position: each time is
 * then the first new position's plus how much later the engine computed it. Otherwise the samples
 * as recorded, on the window's clock.
 *
 * An engine that runs in the page computes each position for a frame time (Lenis: the time passed
 * to `lenis.raf()`), and the page sees it when the callback runs. Frames the page could not run on
 * time, because its main thread was busy just as a scroll began, run back to back with their own
 * frame times: in Chromium, three Lenis steps of a frame each arrived within 1.8 ms of each other.
 * On the window's clock that read as two frames' movement in one frame, and two captures of one
 * build had peak velocities of 10.78 and 5.37 px/ms (the astro-lenis example, under load); against
 * a capture whose frames ran on time, the easing curve deviated by 12% at 4% of the movement. On
 * the engine's clock each step spans its frame. A position the engine did not compute in a frame
 * (Lenis following a native scroll) leaves its time where it was, and the window's clock is used.
 * The duration still counts on the window's clock, from the interaction to the settled position.
 */
function onEngineClock(s: readonly ScrollSample[], from: number): readonly ScrollSample[] {
  const anchor = s[from];
  if (anchor?.engineTime === undefined) return s;
  for (let i = from + 1; i < s.length; i++) {
    const e = s[i]!.engineTime;
    if (e === undefined) return s;
    const dt = e - s[i - 1]!.engineTime!;
    const moved = Math.abs(s[i]!.animatedScroll - s[i - 1]!.animatedScroll) > MOVE_EPSILON;
    if (moved ? !(dt > 0) : !(dt >= 0)) return s;
  }
  const { time, engineTime } = anchor;
  return s.map((p, i) => (i < from ? p : { ...p, time: time + (p.engineTime! - engineTime) }));
}

function movement(s: readonly ScrollSample[]): Movement | null {
  let first = -1;
  let lastMoved = -1;
  for (let i = 1; i < s.length; i++) {
    if (Math.abs(s[i]!.animatedScroll - s[i - 1]!.animatedScroll) > MOVE_EPSILON) {
      if (first === -1) first = i - 1;
      lastMoved = i;
    }
  }
  if (first === -1) return null;
  const start = s[first]!.animatedScroll;
  const end = s.at(-1)!.animatedScroll;
  // The movement ends where the scroller came within SETTLE_DISTANCE_PX of its final position for
  // good, not at its last sub-pixel step.
  let last = lastMoved;
  while (last > first + 1 && Math.abs(s[last - 1]!.animatedScroll - end) <= SETTLE_DISTANCE_PX)
    last--;
  const t0 = s[first]!.time;
  const t1 = s[last]!.time;
  // Where the curves begin. The rest sample before the first move is re-stamped to the window
  // origin: 1/60 s before the first new position when the scroll opened the window (whatever the
  // frame rate), earlier when the interaction or another animation did. An engine moves once per
  // frame, so the curves begin a frame (the median interval while moving) before the first new
  // position. The duration still counts from the origin, so a scroll that starts later takes
  // longer.
  const timed = onEngineClock(s, first + 1);
  const frame = frameInterval(timed, first + 1, last);
  const curveStart = frame === null ? t0 : timed[first + 1]!.time - frame;
  return {
    first,
    lastMoved,
    last,
    start,
    end,
    t0,
    t1,
    curveStart,
    span: timed[last]!.time - curveStart,
    moving: timed.slice(first, last + 1),
    timed,
  };
}

/**
 * Normalized progress (0..1 of the distance) over normalized movement time (0..1): the rest
 * position, then every observed one. Unlike the metrics' 33-point curve, every sample is kept, so
 * where a curve reached a given progress is known between the points.
 */
type ProgressPath = { t: number; y: number }[];

function progressPath(record: ScrollMotionRecord, config: ComparisonConfig): ProgressPath | null {
  const m = movement(record.samples);
  if (!m) return null;
  const distance = m.end - m.start;
  if (!(Math.abs(distance) > config.scroll.positionTolerancePx) || !(m.span > 0)) return null;
  // The rest position sits at the curve's start, a frame before the first new position.
  return m.moving.map((p, i) => ({
    t: i === 0 ? 0 : (p.time - m.curveStart) / m.span,
    y: (p.animatedScroll - m.start) / distance,
  }));
}

/** Normalized time at which a path first reaches progress `q`; null when it never does. */
function reached(path: ProgressPath, q: number): number | null {
  if (path[0]!.y >= q) return path[0]!.t;
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1]!;
    const b = path[i]!;
    if (b.y >= q) return a.t + ((q - a.y) * (b.t - a.t)) / (b.y - a.y);
  }
  return null;
}

const round = (n: number, digits = 3) => {
  const f = 10 ** digits;
  return Math.round(n * f) / f;
};

/**
 * Shortest interval (ms) a velocity is derived over. Scroll engines move once per frame, and
 * Firefox and WebKit report time in whole milliseconds, so two samples can be 1 ms apart with a
 * whole frame's movement between them: their quotient is noise, not speed (WebKit showed
 * "78 px/ms"). Each velocity spans at least three quarters of a 60 Hz frame.
 */
export const MIN_VELOCITY_INTERVAL_MS = 12;

function velocities(samples: readonly ScrollSample[]): { t: number; v: number }[] {
  const out: { t: number; v: number }[] = [];
  let j = 0;
  for (let i = 1; i < samples.length; i++) {
    const t = samples[i]!.time;
    // The latest earlier sample at least MIN_VELOCITY_INTERVAL_MS before this one.
    while (j + 1 < i && t - samples[j + 1]!.time >= MIN_VELOCITY_INTERVAL_MS) j++;
    const dt = t - samples[j]!.time;
    if (dt < MIN_VELOCITY_INTERVAL_MS) continue;
    out.push({
      t: (t + samples[j]!.time) / 2,
      v: (samples[i]!.animatedScroll - samples[j]!.animatedScroll) / dt,
    });
  }
  return out;
}

/**
 * Whether a native scroller's positions reached the page unevenly while it moved: some frames
 * brought no new position and others two. Firefox animates smooth scrolling off the main thread
 * and its positions arrive up to a frame late; a wheel step without smooth scrolling moves at
 * the pace of its wheel events. The movement's timing is then only known to about a frame, so
 * its easing curve and peak velocity are too; positions, duration and settling are not affected.
 * Scroll engines that run in the page (Lenis) are never uneven.
 */
export function unevenDelivery(record: ScrollMotionRecord): boolean {
  if (record.source !== "native") return false;
  const s = record.samples;
  let first = -1;
  let last = -1;
  for (let i = 1; i < s.length; i++) {
    if (Math.abs(s[i]!.animatedScroll - s[i - 1]!.animatedScroll) <= MOVE_EPSILON) continue;
    if (first === -1) first = i;
    last = i;
  }
  // Intervals between moving samples. The rest sample before the first one is re-stamped to the
  // window origin, so that first interval says nothing about delivery.
  const steps: { dt: number; dp: number }[] = [];
  for (let i = first + 1; i <= last; i++)
    steps.push({
      dt: s[i]!.time - s[i - 1]!.time,
      dp: Math.abs(s[i]!.animatedScroll - s[i - 1]!.animatedScroll),
    });
  if (steps.length < 3) return false;
  const frame = steps.map((x) => x.dt).sort((a, b) => a - b)[Math.floor(steps.length / 2)]!;
  return steps.some(
    ({ dt, dp }) =>
      // Two positions within one frame.
      dt < frame * 0.5 ||
      // A frame without a new position while moving at least 2 px per frame. (Slower, a
      // position rounded to whole pixels, as Chromium and WebKit report it, can repeat.)
      (dt > frame * 1.5 && dp / (dt / frame) >= 2),
  );
}

const UNEVEN =
  "uncertain: this native scroll's positions reached the page unevenly, up to a frame late";

function interpolate(points: readonly { t: number; y: number }[], t: number): number {
  if (!points.length) return 0;
  if (t <= points[0]!.t) return points[0]!.y;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!;
    const b = points[i]!;
    if (t <= b.t) return b.t === a.t ? b.y : a.y + ((b.y - a.y) * (t - a.t)) / (b.t - a.t);
  }
  return points[points.length - 1]!.y;
}

/** Derives comparable metrics from one scroll record. */
export function scrollMetrics(record: ScrollMotionRecord, config: ComparisonConfig): ScrollMetrics {
  const s = record.samples;
  const empty: ScrollMetrics = {
    samples: s.length,
    axis: record.axis,
    start: s[0]?.animatedScroll ?? 0,
    end: s.at(-1)?.animatedScroll ?? 0,
    target: s.at(-1)?.targetScroll ?? 0,
    distance: 0,
    movementStart: null,
    duration: null,
    unsettled: false,
    peakVelocity: 0,
    peakVelocityAt: null,
    overshoot: 0,
    directionChanges: 0,
    meanLag: 0,
    maxLag: 0,
    curve: null,
    velocityCurve: null,
  };
  const m = movement(s);
  if (!m) return empty;
  const { first, lastMoved, last, start, end, t0, t1, curveStart, span, moving, timed } = m;
  const duration = Math.max(0, t1 - t0);
  // Velocities come from samples observed while moving, on the movement's clock. The rest sample
  // before the first move is re-stamped to the window origin, so how long the first move took is
  // unknown: in headless WebKit (30 fps) a whole frame's jump can sit 1 ms after it, which read as
  // a peak twice the real one and made the same build's peak velocity differ by 90% between runs.
  const v = velocities(moving.slice(1));
  let peak = 0;
  let peakAt: number | null = null;
  for (const p of v) {
    if (Math.abs(p.v) > peak) {
      peak = Math.abs(p.v);
      peakAt = span > 0 ? (p.t - curveStart) / span : 0;
    }
  }
  const direction = Math.sign(end - start);
  let overshoot = 0;
  for (const p of moving) overshoot = Math.max(overshoot, direction * (p.animatedScroll - end));
  let directionChanges = 0;
  let lastSign = 0;
  let anchor = moving[0]!.animatedScroll;
  for (const p of moving) {
    const d = p.animatedScroll - anchor;
    if (Math.abs(d) < DIRECTION_EPSILON) continue;
    const sign = Math.sign(d);
    if (lastSign !== 0 && sign !== lastSign) directionChanges++;
    lastSign = sign;
    anchor = p.animatedScroll;
  }
  let lagSum = 0;
  let maxLag = 0;
  for (const p of moving) {
    const lag = Math.abs(p.animatedScroll - p.actualScroll);
    lagSum += lag;
    maxLag = Math.max(maxLag, lag);
  }
  // Still moving when the window closed: judged on every step, the sub-pixel ones included.
  const lastV =
    (lastMoved === last ? v : velocities(timed.slice(first + 1, lastMoved + 1))).at(-1)?.v ?? 0;
  const final = s.at(-1)!;
  const unsettled =
    lastMoved === s.length - 1 &&
    (Math.abs(lastV) > config.scroll.settleVelocity ||
      Math.abs(final.targetScroll - final.animatedScroll) > config.scroll.positionTolerancePx);

  const distance = end - start;
  let curve: number[] | null = null;
  let velocityCurve: number[] | null = null;
  if (Math.abs(distance) > config.scroll.positionTolerancePx && span > 0) {
    // The rest position sits at the curve's start, a frame before the first new position.
    const pos = moving.map((p, i) => ({
      t: i === 0 ? 0 : (p.time - curveStart) / span,
      y: p.animatedScroll,
    }));
    const vel = v.map((p) => ({
      t: (p.t - curveStart) / span,
      y: peak > 0 ? Math.abs(p.v) / peak : 0,
    }));
    curve = [];
    velocityCurve = [];
    for (let k = 0; k < CURVE_POINTS; k++) {
      const x = k / (CURVE_POINTS - 1);
      curve.push(round((interpolate(pos, x) - start) / distance, 4));
      velocityCurve.push(round(interpolate(vel, x), 4));
    }
  }
  return {
    samples: s.length,
    axis: record.axis,
    start: round(start),
    end: round(end),
    target: round(final.targetScroll),
    distance: round(distance),
    movementStart: round(t0),
    duration: round(duration),
    unsettled,
    peakVelocity: round(peak, 4),
    peakVelocityAt: peakAt === null ? null : round(peakAt, 4),
    overshoot: round(Math.max(0, overshoot)),
    directionChanges,
    meanLag: round(lagSum / moving.length),
    maxLag: round(maxLag),
    curve,
    velocityCurve,
  };
}

/**
 * How far two progress curves differ, compared from the first progress both captures observed,
 * each over the rest of its own movement.
 *
 * Nothing is observed between a scroller's rest position and its first new one: before that the
 * curve is a straight line from where the movement is assumed to begin. An engine's first step
 * covers however long the page took to draw its next frame, so when the page misses a frame just
 * as a scroll begins (a busy main thread, a loaded CI machine), the same scroll's first new
 * position comes a frame or more later and that much further along: at 30 frames a second, one
 * missed frame makes Lenis's first step 33% of the distance instead of 18%. Compared from the
 * rest position, two captures of one build read as "progress deviates up to 13% of the distance
 * at 3% of the movement" (headless WebKit in CI). From the larger of the two first steps on, both
 * curves are observed and the same scroll follows the same path. A different easing differs
 * after it too; a scroll that only moves faster or slower is reported by its duration and peak
 * velocity.
 */
function curveDeviation(
  a: ProgressPath,
  b: ProgressPath,
): { maxDeviation: number; maxDeviationAt: number; meanDeviation: number } {
  const observed = Math.max(a[1]!.y, b[1]!.y);
  const fromA = reached(a, observed);
  const fromB = reached(b, observed);
  // A first step past where the other scroll ever got (an overshoot) leaves nothing in common.
  const [sa, sb] = fromA === null || fromB === null ? [0, 0] : [fromA, fromB];
  let max = 0;
  let at = sa;
  let sum = 0;
  for (let k = 0; k < CURVE_POINTS; k++) {
    const u = k / (CURVE_POINTS - 1);
    const x = sa + u * (1 - sa);
    const d = Math.abs(interpolate(a, x) - interpolate(b, sb + u * (1 - sb)));
    sum += d;
    if (d > max) {
      max = d;
      at = x;
    }
  }
  return {
    maxDeviation: round(max, 4),
    maxDeviationAt: round(at, 4),
    meanDeviation: round(sum / CURVE_POINTS, 4),
  };
}

const px = (n: number) => `${round(n, 1)}px`;
const ms = (n: number) => `${Math.round(n)}ms`;

function scrollDrafts(
  b: ScrollMotionRecord,
  c: ScrollMotionRecord,
  mb: ScrollMetrics,
  mc: ScrollMetrics,
  config: ComparisonConfig,
): { drafts: ChangeDraft[]; curve: ScrollComparison["curve"] } {
  const sc = config.scroll;
  const drafts: ChangeDraft[] = [];
  const incomplete =
    b.completeness.status !== "complete" ||
    c.completeness.status !== "complete" ||
    mb.unsettled ||
    mc.unsettled;
  const measurement = incomplete ? "incomplete" : "measured";
  // Curve and peak velocity depend on when each position arrived (see unevenDelivery).
  const uneven = unevenDelivery(b) || unevenDelivery(c);
  const timing = (severity: Severity, message: string) =>
    uneven
      ? { severity: "uncertain" as const, message: `${message} (${UNEVEN})` }
      : { severity, message };

  if (b.source !== c.source) {
    drafts.push({
      kind: "scroll-config",
      rule: "scroll-curve",
      before: b.source,
      after: c.source,
      measurement: "measured",
      severity: "warning",
      message: `Scroll engine ${b.source} → ${c.source}`,
    });
  }
  for (const key of new Set([...Object.keys(b.config), ...Object.keys(c.config)])) {
    const vb = b.config[key] ?? null;
    const vc = c.config[key] ?? null;
    if (vb === vc) continue;
    drafts.push({
      kind: "scroll-config",
      rule: "scroll-curve",
      property: key,
      before: vb,
      after: vc,
      measurement: "measured",
      severity: "info",
      message: `Scroll setting ${key}: ${String(vb)} → ${String(vc)}`,
    });
  }

  for (const [kind, label, before, after] of [
    ["scroll-start", "Scroll starts at", mb.start, mc.start],
    // Target before end: a different target explains a different end, reported once.
    ["scroll-target", "Scroll target", mb.target, mc.target],
    ["scroll-end", "Scroll ends at", mb.end, mc.end],
  ] as const) {
    const sev = magnitudeSeverity(
      Math.abs(after - before),
      sc.positionTolerancePx,
      sc.warnPositionPx,
    );
    if (!sev) continue;
    // A different target explains a different end; report the end once.
    if (kind === "scroll-end" && drafts.some((d) => d.kind === "scroll-target")) continue;
    drafts.push({
      kind,
      rule: "scroll-position",
      before,
      after,
      delta: round(after - before),
      unit: "px",
      measurement,
      severity: sev,
      message: `${label} ${px(before)} → ${px(after)} (${after - before > 0 ? "+" : ""}${px(after - before)})`,
    });
  }

  if (mb.duration !== null && mc.duration !== null) {
    const abs = Math.abs(mc.duration - mb.duration);
    if (abs > sc.durationToleranceMs) {
      const rel = mb.duration > 0 ? abs / mb.duration : Number.POSITIVE_INFINITY;
      drafts.push({
        kind: "scroll-duration",
        rule: "scroll-duration",
        before: mb.duration,
        after: mc.duration,
        delta: round(mc.duration - mb.duration),
        unit: "ms",
        measurement,
        severity: abs >= sc.warnDurationMs && rel >= sc.warnDurationRelative ? "warning" : "info",
        message: `Scroll takes ${ms(mb.duration)} → ${ms(mc.duration)} to settle (${mc.duration > mb.duration ? "+" : ""}${ms(mc.duration - mb.duration)})`,
      });
    }
  } else if ((mb.duration === null) !== (mc.duration === null)) {
    drafts.push({
      kind: "scroll-duration",
      rule: "scroll-duration",
      before: mb.duration,
      after: mc.duration,
      measurement,
      severity: "warning",
      message:
        mb.duration === null
          ? "Scroller now moves during this checkpoint"
          : "Scroller no longer moves during this checkpoint",
    });
  }

  let curve: ScrollComparison["curve"] = null;
  const pb = mb.curve && progressPath(b, config);
  const pc = mc.curve && progressPath(c, config);
  if (pb && pc) {
    curve = curveDeviation(pb, pc);
    if (curve.maxDeviation > sc.curveTolerance) {
      drafts.push({
        kind: "scroll-curve",
        rule: "scroll-curve",
        before: null,
        after: null,
        delta: curve.maxDeviation,
        measurement,
        ...timing(
          curve.maxDeviation >= sc.warnCurveDeviation ? "warning" : "info",
          `Scroll easing changed: progress deviates up to ${Math.round(curve.maxDeviation * 100)}% of the distance at ${Math.round(curve.maxDeviationAt * 100)}% of the movement`,
        ),
      });
    }
  }

  if (mb.peakVelocity > 0 && mc.peakVelocity > 0) {
    const rel = Math.abs(mc.peakVelocity - mb.peakVelocity) / mb.peakVelocity;
    if (rel > sc.velocityTolerance) {
      drafts.push({
        kind: "scroll-velocity",
        rule: "scroll-velocity",
        before: mb.peakVelocity,
        after: mc.peakVelocity,
        delta: round(mc.peakVelocity - mb.peakVelocity, 4),
        unit: "px/ms",
        measurement,
        ...timing(
          rel > sc.velocityTolerance * 2 ? "warning" : "info",
          `Peak scroll velocity ${round(mb.peakVelocity, 2)} → ${round(mc.peakVelocity, 2)} px/ms (${mc.peakVelocity > mb.peakVelocity ? "+" : "-"}${Math.round(rel * 100)}%)`,
        ),
      });
    }
  }

  const tol = sc.overshootTolerancePx;
  if (Math.abs(mc.overshoot - mb.overshoot) > tol) {
    const appeared = mb.overshoot <= tol && mc.overshoot > tol;
    const vanished = mb.overshoot > tol && mc.overshoot <= tol;
    drafts.push({
      kind: "scroll-overshoot",
      rule: "scroll-overshoot",
      before: mb.overshoot,
      after: mc.overshoot,
      delta: round(mc.overshoot - mb.overshoot),
      unit: "px",
      measurement,
      severity: appeared || vanished ? "warning" : "info",
      message: appeared
        ? `Scroll now overshoots by ${px(mc.overshoot)} before settling`
        : vanished
          ? "Scroll no longer overshoots"
          : `Overshoot ${px(mb.overshoot)} → ${px(mc.overshoot)}`,
    });
  }
  if (mb.directionChanges !== mc.directionChanges) {
    drafts.push({
      kind: "scroll-direction",
      rule: "scroll-curve",
      before: mb.directionChanges,
      after: mc.directionChanges,
      measurement,
      severity: "info",
      message: `Direction changes during the scroll ${mb.directionChanges} → ${mc.directionChanges}`,
    });
  }
  if (Math.abs(mc.meanLag - mb.meanLag) > sc.positionTolerancePx * 2) {
    drafts.push({
      kind: "scroll-lag",
      rule: "scroll-velocity",
      before: mb.meanLag,
      after: mc.meanLag,
      delta: round(mc.meanLag - mb.meanLag),
      unit: "px",
      measurement,
      severity: "info",
      message: `Smooth-scroll lag (rendered vs. native position) ${px(mb.meanLag)} → ${px(mc.meanLag)} on average`,
    });
  }
  if ((mb.unsettled || mc.unsettled) && drafts.length === 0) {
    drafts.push({
      kind: "scroll-duration",
      rule: "scroll-duration",
      before: mb.unsettled,
      after: mc.unsettled,
      measurement: "incomplete",
      severity: "uncertain",
      message:
        "Scroller had not settled when the checkpoint was captured; add a waitForScrollSettled step",
    });
  }
  return { drafts, curve };
}

/** Pairs scroll records: same id, then same wrapper + axis with a different engine. */
export function matchScroll(
  baseline: readonly ScrollMotionRecord[],
  candidate: readonly ScrollMotionRecord[],
): {
  matches: [ScrollMotionRecord, ScrollMotionRecord][];
  removed: ScrollMotionRecord[];
  added: ScrollMotionRecord[];
} {
  const restB = [...baseline];
  const restC = [...candidate];
  const matches: [ScrollMotionRecord, ScrollMotionRecord][] = [];
  const take = (pred: (b: ScrollMotionRecord, c: ScrollMotionRecord) => boolean) => {
    for (const b of [...restB]) {
      const c = restC.find((x) => pred(b, x));
      if (!c) continue;
      matches.push([b, c]);
      restB.splice(restB.indexOf(b), 1);
      restC.splice(restC.indexOf(c), 1);
    }
  };
  take((b, c) => b.id === c.id);
  const where = (r: ScrollMotionRecord) => `${r.wrapper?.key ?? "window"}|${r.axis}`;
  take((b, c) => where(b) === where(c));
  return { matches, removed: restB, added: restC };
}

export function compareScrollRecords(
  baseline: readonly ScrollMotionRecord[],
  candidate: readonly ScrollMotionRecord[],
  config: ComparisonConfig,
): ScrollComparison[] {
  const { matches, removed, added } = matchScroll(baseline, candidate);
  const out: ScrollComparison[] = [];
  const rank = { critical: 3, warning: 2, info: 1, uncertain: 0 } as const;
  for (const [b, c] of matches) {
    const mb = scrollMetrics(b, config);
    const mc = scrollMetrics(c, config);
    const { drafts, curve } = scrollDrafts(b, c, mb, mc, config);
    const changes = finalizeChanges(drafts, config, null);
    const severity = changes.reduce<Severity | null>(
      (acc, ch) => (acc === null || rank[ch.severity] > rank[acc] ? ch.severity : acc),
      null,
    );
    out.push({
      key: b.id,
      source: c.source,
      status: changes.length ? "changed" : "unchanged",
      baseline: mb,
      candidate: mc,
      curve,
      changes,
      severity,
    });
  }
  for (const b of removed)
    out.push({
      key: b.id,
      source: b.source,
      status: "removed",
      baseline: scrollMetrics(b, config),
      candidate: null,
      curve: null,
      changes: [],
      severity: null,
    });
  for (const c of added)
    out.push({
      key: c.id,
      source: c.source,
      status: "added",
      baseline: null,
      candidate: scrollMetrics(c, config),
      curve: null,
      changes: [],
      severity: null,
    });
  return out;
}
