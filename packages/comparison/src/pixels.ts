import type {
  Change,
  ComparisonConfig,
  PixelComparison,
  PixelMetrics,
  PixelMotionRecord,
  PixelSample,
  Severity,
} from "@motionpr/core";
import { maxSeverity } from "@motionpr/core";
import { finalizeChanges, type ChangeDraft } from "./severity.ts";

/**
 * Movement inside canvases and videos is compared like scroll motion: through metrics of the
 * observed path, not through declared timing, which nobody reports. Everything here is estimated
 * from pixels, so every change is `estimated`, and the tolerances are those of the measurement:
 * two captures of one build in one engine stay within them (`pixels.integration.test.ts` checks it).
 */
const CURVE_POINTS = 33;
/** Speeds are derived over at least this long: a frame more or less is not a change of speed. */
const MIN_INTERVAL_MS = 24;
/** The movement is over once it stays this close (share of the path) to where it ends. */
const REST = 0.005;
/**
 * Curves are laid over each other where they pass these shares of the path, not where they begin
 * and end: the first and last fractions of an eased movement are below what pixels show, and a
 * frame more or less there would shift the whole curve.
 */
const FROM = 0.04;
const TO = 0.96;

const round = (n: number, digits = 2) => {
  const f = 10 ** digits;
  return Math.round(n * f) / f || 0;
};
const px = (n: number) => `${Math.round(n)}px`;
const ms = (n: number) => `${Math.round(n)}ms`;
const signed = (n: number, format: (n: number) => string) =>
  `${n > 0 ? "+" : "-"}${format(Math.abs(n))}`;
const percent = (n: number) => `${Math.round(n * 100)}%`;

/** Progress over time: strictly increasing times, never decreasing progress. */
type Curve = { t: number; y: number }[];

interface Movement {
  metrics: PixelMetrics;
  /** Cumulative path (px, or brightness change) over time, from a frame before it began. */
  curve: Curve;
}

function interpolate(points: Curve, t: number): number {
  const first = points[0]!;
  if (t <= first.t) return first.y;
  for (let i = 1; i < points.length; i++) {
    const b = points[i]!;
    if (t > b.t) continue;
    const a = points[i - 1]!;
    return b.t === a.t ? b.y : a.y + ((b.y - a.y) * (t - a.t)) / (b.t - a.t);
  }
  return points.at(-1)!.y;
}

/** When a curve first reaches `y`. */
function reached(points: Curve, y: number): number {
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!;
    const b = points[i]!;
    if (b.y >= y)
      return b.y === a.y ? a.t : a.t + ((b.t - a.t) * Math.max(0, y - a.y)) / (b.y - a.y);
  }
  return points.at(-1)!.t;
}

function median(values: number[]): number {
  return values.sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0;
}

function movement(record: PixelMotionRecord, media: boolean): Movement {
  const s: readonly PixelSample[] = record.samples;
  const last = s.at(-1);
  const total = last?.travel ?? 0;
  // Less than a pixel of the copies is not movement; its colours may still have changed.
  const measure = total > record.grid.scale * 1.5 ? "travel" : "change";
  const empty: PixelMetrics = {
    samples: s.length,
    measure,
    distance: 0,
    angle: null,
    travel: 0,
    movementStart: null,
    duration: null,
    peakSpeed: 0,
    meanSpeed: 0,
    coverage: 0,
    endless: record.endless,
    curve: null,
    velocityCurve: null,
  };
  if (!last || s.length < 2) return { metrics: empty, curve: [] };

  const time = (p: PixelSample) => (media ? p.mediaTime! : p.time);
  const points: Curve = [];
  let y = 0;
  for (const [i, p] of s.entries()) {
    y = measure === "travel" ? Math.max(y, p.travel) : y + p.change;
    const t = time(p);
    const before = points.at(-1);
    // Two pictures within the clock's resolution are one moment.
    if (before && t <= before.t) before.y = y;
    else points.push({ t, y: i === 0 ? 0 : y });
  }
  const end = points.at(-1)!.y;
  if (points.length < 2 || !(end > 0)) return { metrics: empty, curve: [] };
  // Nothing is seen between the last picture at rest and the first that moved: it is taken to
  // have begun a frame before that one, however long the browser took to show it.
  const frame = median(points.slice(1).map((p, i) => p.t - points[i]!.t));
  points[0] = { t: points[1]!.t - frame, y: 0 };
  let lastMove = points.length - 1;
  while (lastMove > 1 && end - points[lastMove - 1]!.y <= end * REST) lastMove--;
  const start = points[0].t;
  const duration = points[lastMove]!.t - start;

  const speeds: Curve = [];
  // Between pictures that moved: when the first movement began is only known to a frame.
  for (let i = 2, j = 1; i < points.length; i++) {
    while (j + 1 < i && points[i]!.t - points[j + 1]!.t >= MIN_INTERVAL_MS) j++;
    const dt = points[i]!.t - points[j]!.t;
    if (dt >= MIN_INTERVAL_MS * 0.6)
      speeds.push({ t: (points[i]!.t + points[j]!.t) / 2, y: (points[i]!.y - points[j]!.y) / dt });
  }
  const unit = measure === "travel" ? 1 : 1000;
  const peak = Math.max(0, ...speeds.map((p) => p.y));
  const distance = measure === "travel" ? Math.hypot(last.x, last.y) : 0;
  const sampled = (points: Curve, scale: number) =>
    Array.from({ length: CURVE_POINTS }, (_, k) =>
      round(interpolate(points, start + (duration * k) / (CURVE_POINTS - 1)) / scale, 4),
    );
  return {
    curve: points,
    metrics: {
      ...empty,
      distance: round(distance, 1),
      // A direction only where the region went somewhere: a rotation drifts by a few pixels.
      angle:
        distance > Math.max(record.grid.scale * 3, total * 0.3)
          ? round((Math.atan2(last.y, last.x) * 180) / Math.PI, 1)
          : null,
      travel: measure === "travel" ? round(total, 1) : 0,
      movementStart: round(s[0]!.time),
      duration: round(duration, 1),
      peakSpeed: round(peak * unit, 4),
      meanSpeed: duration > 0 ? round((end / duration) * unit, 4) : 0,
      coverage: Math.max(...s.map((p) => p.coverage)),
      curve: duration > 0 ? sampled(points, end) : null,
      velocityCurve: duration > 0 && speeds.length && peak > 0 ? sampled(speeds, peak) : null,
    },
  };
}

/** Derives comparable metrics from one record. */
export function pixelMetrics(record: PixelMotionRecord, media = false): PixelMetrics {
  return movement(record, media).metrics;
}

/** How far two progress curves lie apart between FROM and TO of their paths. */
function curveDeviation(a: Curve, b: Curve): { maxDeviation: number; maxDeviationAt: number } {
  const normalized = (c: Curve) => {
    const end = c.at(-1)!.y;
    const from = reached(c, end * FROM);
    const span = reached(c, end * TO) - from;
    return (u: number) => interpolate(c, from + span * u) / end;
  };
  const fa = normalized(a);
  const fb = normalized(b);
  let max = 0;
  let at = 0;
  for (let k = 0; k < CURVE_POINTS; k++) {
    const u = k / (CURVE_POINTS - 1);
    const d = Math.abs(fa(u) - fb(u));
    if (d > max) {
      max = d;
      at = u;
    }
  }
  return { maxDeviation: round(max, 4), maxDeviationAt: round(at, 4) };
}

/** Samples a curve needs before its shape says anything. */
const MIN_CURVE_SAMPLES = 6;

function pixelDrafts(
  b: PixelMotionRecord,
  c: PixelMotionRecord,
  config: ComparisonConfig,
): {
  drafts: ChangeDraft[];
  curve: PixelComparison["curve"];
  metrics: [PixelMetrics, PixelMetrics];
} {
  const pc = config.pixels;
  const media = b.clock === "media" && c.clock === "media";
  const mb = movement(b, media);
  const mc = movement(c, media);
  const before = mb.metrics;
  const after = mc.metrics;
  const metrics: [PixelMetrics, PixelMetrics] = [before, after];
  // Both pictures went somewhere. Turning and growing are measured with a third of the precision.
  const straight = before.angle !== null && after.angle !== null;
  const loose = straight ? 1 : ROUNDABOUT;
  const drafts: ChangeDraft[] = [];
  const incomplete = [b, c].some((r) => r.completeness.status !== "complete");
  const measurement = incomplete ? ("incomplete" as const) : ("estimated" as const);

  for (const key of ["playbackRate", "loop"]) {
    const from = b.meta[key] ?? null;
    const to = c.meta[key] ?? null;
    if (from === to) continue;
    drafts.push({
      kind: "pixel-duration",
      rule: "pixel-duration",
      property: key,
      before: from,
      after: to,
      measurement: "measured",
      severity: "warning",
      message:
        key === "loop"
          ? `The video ${to ? "now loops" : "no longer loops"}`
          : `Playback rate ${String(from)} → ${String(to)}`,
    });
  }

  if (before.endless !== after.endless) {
    drafts.push({
      kind: "pixel-duration",
      rule: "pixel-duration",
      before: before.endless ? "never rests" : before.duration,
      after: after.endless ? "never rests" : after.duration,
      measurement,
      severity: "warning",
      message: after.endless
        ? `The picture no longer comes to rest (before: after ${ms(before.duration ?? 0)})`
        : `The picture now comes to rest after ${ms(after.duration ?? 0)} (before: it kept moving)`,
    });
    return { drafts, curve: null, metrics };
  }
  const rate = (from: number, to: number) => Math.abs(to - from) / Math.max(from, 1e-9);
  if (before.endless) {
    // Each capture saw another part of it, so its path and its curve say nothing.
    const change = rate(before.meanSpeed, after.meanSpeed);
    if (before.measure === after.measure && change > pc.velocityTolerance)
      drafts.push({
        kind: "pixel-velocity",
        rule: "pixel-velocity",
        before: before.meanSpeed,
        after: after.meanSpeed,
        measurement,
        severity: "uncertain",
        message: `Mean speed of a picture that never rests ${round(before.meanSpeed, 2)} → ${round(after.meanSpeed, 2)} (${signed(after.meanSpeed - before.meanSpeed, () => percent(change))}; uncertain: the captures saw different parts of it)`,
      });
    return { drafts, curve: null, metrics };
  }

  if (before.measure !== after.measure) {
    drafts.push({
      kind: "pixel-distance",
      rule: "pixel-path",
      before: before.travel,
      after: after.travel,
      unit: "px",
      measurement,
      severity: "warning",
      message:
        after.measure === "travel"
          ? `The picture now moves ${px(after.travel)}; before it only changed in place`
          : `The picture no longer moves (before: ${px(before.travel)}); it only changes in place`,
    });
  } else if (before.measure === "travel") {
    // What one pixel of the copies covers on the page is what a position is known to.
    const unit = Math.max(pc.distanceTolerancePx, b.grid.scale, c.grid.scale);
    const [from, to] = straight ? [before.distance, after.distance] : [before.travel, after.travel];
    const difference = Math.abs(to - from);
    const share = difference / Math.max(from, to);
    if (difference > unit && share > pc.distanceTolerance * loose)
      drafts.push({
        kind: "pixel-distance",
        rule: "pixel-path",
        before: from,
        after: to,
        delta: round(to - from, 1),
        unit: "px",
        measurement,
        severity: share >= pc.warnDistance * Math.sqrt(loose) ? "warning" : "info",
        message: `Picture moves ${px(from)} → ${px(to)} (${signed(to - from, px)})`,
      });
    if (straight) {
      const turn = ((after.angle! - before.angle! + 540) % 360) - 180;
      // A small turn of a short path is within a pixel of the copies.
      const drift = Math.abs(Math.sin((turn * Math.PI) / 180)) * Math.min(from, to);
      if (Math.abs(turn) > pc.angleTolerance && (drift > unit || Math.abs(turn) > 90))
        drafts.push({
          kind: "pixel-direction",
          rule: "pixel-path",
          before: before.angle,
          after: after.angle,
          delta: round(turn, 1),
          unit: "deg",
          measurement,
          severity: Math.abs(turn) >= pc.warnAngle ? "warning" : "info",
          message: `Picture moves in another direction: ${Math.round(before.angle!)}° → ${Math.round(after.angle!)}° (0° is right, 90° down)`,
        });
    }
  }

  if (before.duration !== null && after.duration !== null) {
    const difference = Math.abs(after.duration - before.duration);
    if (difference > pc.durationToleranceMs)
      drafts.push({
        kind: "pixel-duration",
        rule: "pixel-duration",
        before: before.duration,
        after: after.duration,
        delta: round(after.duration - before.duration, 1),
        unit: "ms",
        measurement,
        severity:
          difference >= pc.warnDurationMs &&
          difference / Math.max(before.duration, 1) >= pc.warnDurationRelative
            ? "warning"
            : "info",
        message: `Picture ${before.measure === "travel" ? "moves" : "changes"} for ${ms(before.duration)} → ${ms(after.duration)} (${signed(after.duration - before.duration, ms)})`,
      });
  }

  let curve: PixelComparison["curve"] = null;
  const shaped = (m: Movement) => m.curve.length >= MIN_CURVE_SAMPLES;
  if (before.measure === after.measure && shaped(mb) && shaped(mc)) {
    curve = curveDeviation(mb.curve, mc.curve);
    if (curve.maxDeviation > pc.curveTolerance)
      drafts.push({
        kind: "pixel-curve",
        rule: "pixel-curve",
        before: null,
        after: null,
        delta: curve.maxDeviation,
        measurement,
        severity: curve.maxDeviation >= pc.warnCurveDeviation ? "warning" : "info",
        message: `Easing of the picture's movement changed: progress deviates up to ${percent(curve.maxDeviation)} of the path at ${percent(curve.maxDeviationAt)} of the movement`,
      });
    const change = rate(before.peakSpeed, after.peakSpeed);
    const tolerance = pc.velocityTolerance * Math.min(loose, 2);
    if (before.measure === "travel" && before.peakSpeed > 0 && change > tolerance)
      drafts.push({
        kind: "pixel-velocity",
        rule: "pixel-velocity",
        before: before.peakSpeed,
        after: after.peakSpeed,
        delta: round(after.peakSpeed - before.peakSpeed, 4),
        unit: "px/ms",
        measurement,
        severity: change > tolerance * 2 ? "warning" : "info",
        message: `Peak speed in the picture ${round(before.peakSpeed)} → ${round(after.peakSpeed)} px/ms (${signed(after.peakSpeed - before.peakSpeed, () => percent(change))})`,
      });
  }
  return { drafts, curve, metrics };
}

/** How much wider the tolerances are for pictures that turn, grow or come back. */
const ROUNDABOUT = 2.5;

const LOW_CONFIDENCE = "uncertain: this element is identified by its position in the page only";

export function comparePixelRecords(
  baseline: readonly PixelMotionRecord[],
  candidate: readonly PixelMotionRecord[],
  config: ComparisonConfig,
): PixelComparison[] {
  const out: PixelComparison[] = [];
  const rest = new Map(candidate.map((r) => [r.id, r]));
  for (const b of baseline) {
    const c = rest.get(b.id);
    rest.delete(b.id);
    if (!c) {
      out.push(oneSided(b, "removed"));
      continue;
    }
    const unreadable = [b, c].filter((r) => r.completeness.status === "metadata-only").length;
    if (unreadable) {
      // Neither side of such a pair can be told from the other; the captures' diagnostics say so.
      out.push({ ...oneSided(b, "removed"), status: "unchanged", candidate: pixelMetrics(c) });
      continue;
    }
    const { drafts, curve, metrics } = pixelDrafts(b, c, config);
    const low =
      config.uncertainOnLowConfidence &&
      (b.element.confidence === "low" || c.element.confidence === "low");
    const changes: Change[] = finalizeChanges(drafts, config, low ? LOW_CONFIDENCE : null);
    out.push({
      key: b.id,
      kind: b.kind,
      status: changes.length ? "changed" : "unchanged",
      baseline: metrics[0],
      candidate: metrics[1],
      curve,
      changes,
      severity: maxSeverity(changes.map((x): Severity => x.severity)),
    });
  }
  for (const c of rest.values()) out.push(oneSided(c, "added"));
  return out;
}

function oneSided(record: PixelMotionRecord, status: "added" | "removed"): PixelComparison {
  const metrics = pixelMetrics(record);
  return {
    key: record.id,
    kind: record.kind,
    status,
    baseline: status === "removed" ? metrics : null,
    candidate: status === "added" ? metrics : null,
    curve: null,
    changes: [],
    severity: null,
  };
}
