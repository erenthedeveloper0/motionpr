import type { AnimationRecord, ComparisonConfig, SpringRecord } from "@motionpr/core";
import { magnitudeSeverity, timingSeverity, type ChangeDraft } from "./severity.ts";

/** Initial-velocity differences (multiples of the distance per second) ignored as noise. */
const VELOCITY_TOLERANCE = 0.25;
/** An initial-velocity change of at least one distance per second is a warning. */
const VELOCITY_WARN = 1;

const pct = (n: number) => Math.round(n * 1000) / 10;
const r2 = (n: number) => Math.round(n * 100) / 100;

/** Declared options that differ, as `damping 15 → 8, mass 1 → 2`. */
function declaredDiff(b: SpringRecord, c: SpringRecord): string {
  const keys = [
    "stiffness",
    "damping",
    "mass",
    "bounce",
    "visualDuration",
    "duration",
    "velocity",
    "restDelta",
    "restSpeed",
  ] as const;
  const unit = (k: (typeof keys)[number]) =>
    k === "visualDuration" || k === "duration" ? "ms" : k === "velocity" ? "/s" : "";
  const parts: string[] = [];
  for (const k of keys) {
    const vb = b.declared[k];
    const vc = c.declared[k];
    if (vb === vc) continue;
    const show = (v: number | undefined) => (v === undefined ? "unset" : `${r2(v)}${unit(k)}`);
    parts.push(`${k} ${show(vb)} → ${show(vc)}`);
  }
  return parts.join(", ");
}

/**
 * Changes between two animations that both follow a spring (Motion), named as spring changes:
 * an overshoot that appears, grows or goes, a later or earlier rest, another initial velocity.
 * They replace the generic duration and easing-curve changes for such pairs, under the `spring`
 * rule (`comparison.severity.spring`).
 */
export function springChanges(
  b: AnimationRecord,
  c: AnimationRecord,
  config: ComparisonConfig,
): ChangeDraft[] {
  const sb = b.spring;
  const sc = c.spring;
  if (!sb || !sc) return [];
  const out: ChangeDraft[] = [];
  const declared = declaredDiff(sb, sc);
  const why = declared ? ` (${declared})` : "";

  // Overshoot, as a share of the distance moved: a spring that starts bouncing is the change a
  // reviewer cares about, whatever the curve does elsewhere.
  const overshootDelta = sc.overshoot - sb.overshoot;
  const tol = config.easing.tolerance;
  const appeared = sb.overshoot <= tol && sc.overshoot > tol;
  const vanished = sb.overshoot > tol && sc.overshoot <= tol;
  const overshootSeverity =
    appeared || vanished
      ? "warning"
      : magnitudeSeverity(Math.abs(overshootDelta), tol, config.easing.warnDeviation);
  if (overshootSeverity) {
    const swings =
      sb.oscillations !== sc.oscillations
        ? `; swings past it ${sc.oscillations}× (was ${sb.oscillations}×)`
        : "";
    out.push({
      kind: "easing",
      rule: "spring",
      before: pct(sb.overshoot),
      after: pct(sc.overshoot),
      delta: r2(pct(overshootDelta)),
      unit: "%",
      measurement: "measured",
      severity: overshootSeverity,
      message: appeared
        ? `Spring now overshoots its target by ${pct(sc.overshoot)}% of the distance (was ${pct(sb.overshoot)}%)${swings}${why}`
        : vanished
          ? `Spring no longer overshoots its target (was ${pct(sb.overshoot)}% of the distance)${swings}${why}`
          : `Spring overshoot ${pct(sb.overshoot)}% → ${pct(sc.overshoot)}% of the distance${swings}${why}`,
    });
  }

  // When it comes to rest.
  if (sb.settleTime === null || sc.settleTime === null) {
    if (sb.settleTime !== sc.settleTime)
      out.push({
        kind: "duration",
        rule: "spring",
        before: sb.settleTime,
        after: sc.settleTime,
        unit: "ms",
        measurement: "measured",
        severity: "warning",
        message:
          sc.settleTime === null
            ? `Spring no longer comes to rest within 20 s (settled after ${sb.settleTime}ms)${why}`
            : `Spring now comes to rest after ${sc.settleTime}ms (did not within 20 s)${why}`,
      });
  } else {
    const severity = timingSeverity(sb.settleTime, sc.settleTime, config);
    if (severity) {
      const delta = sc.settleTime - sb.settleTime;
      out.push({
        kind: "duration",
        rule: "spring",
        before: sb.settleTime,
        after: sc.settleTime,
        delta,
        unit: "ms",
        measurement: "measured",
        severity,
        message: `Spring settles ${Math.abs(delta)}ms ${delta > 0 ? "later" : "earlier"} (${sb.settleTime}ms → ${sc.settleTime}ms)${out.length ? "" : why}`,
      });
    }
  }

  // How fast it starts, relative to the distance (velocity handed on from a gesture or an
  // interrupted animation, or declared).
  const vb = sb.initialVelocity;
  const vc = sc.initialVelocity;
  if (vb !== null && vc !== null) {
    const d = Math.abs(vc - vb);
    const flipped =
      Math.sign(vb) !== Math.sign(vc) &&
      Math.abs(vb) > VELOCITY_TOLERANCE &&
      Math.abs(vc) > VELOCITY_TOLERANCE;
    const severity = flipped ? "warning" : magnitudeSeverity(d, VELOCITY_TOLERANCE, VELOCITY_WARN);
    if (severity)
      out.push({
        kind: "easing",
        rule: "spring",
        before: r2(vb),
        after: r2(vc),
        delta: r2(vc - vb),
        unit: "×distance/s",
        measurement: "measured",
        severity,
        message: `Spring starts with another velocity: ${r2(vb)}× → ${r2(vc)}× the distance per second${out.length ? "" : why}`,
      });
  }
  return out;
}
