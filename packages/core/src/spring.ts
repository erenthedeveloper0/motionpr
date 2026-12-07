/**
 * Spring physics as Motion (the library formerly Framer Motion) resolves and runs it, ported from
 * motion-dom 15 (`animation/generators/spring`). The parameters a developer declares (stiffness,
 * damping and mass, or a bounce with a duration or a visual duration) resolve to physics, and the
 * closed-form response gives what a reviewer sees: how far the spring overshoots its target, when
 * it comes to rest and how fast it starts. Dependency-free: the agent's adapters, the comparison
 * and the report use it.
 *
 * Times are milliseconds; velocities are value units per second, as in Motion's options.
 */

/** Spring options as declared (Motion's transition options; durations converted to ms). */
export interface SpringParameters {
  stiffness?: number;
  damping?: number;
  mass?: number;
  /** -1..1: 0 is critically damped, towards 1 bouncier, below 0 overdamped. */
  bounce?: number;
  /** Time (ms) by which the spring visually arrives; overshoot settles after it. */
  visualDuration?: number;
  /** Time (ms) the spring takes, with `bounce` (a duration-based spring). */
  duration?: number;
  /** Initial velocity in value units per second. */
  velocity?: number;
  /** Distance from the target within which the spring may come to rest. */
  restDelta?: number;
  /** Speed (units per second) below which the spring may come to rest. */
  restSpeed?: number;
}

/** The physics a spring declaration resolves to. */
export interface ResolvedSpring {
  stiffness: number;
  damping: number;
  mass: number;
  /** damping / (2·√(stiffness·mass)): below 1 the spring oscillates, at 1 it is critical. */
  dampingRatio: number;
  /** Declared with `duration`/`bounce`/`visualDuration` instead of physics. */
  timeDefined: boolean;
  /**
   * Resolved from `duration` and `bounce`: such a spring starts from rest (it ignores the
   * velocity it inherits) and ends exactly at `duration`.
   */
  durationBased: boolean;
  /** The duration (ms) of a duration-based spring; null otherwise. */
  duration: number | null;
}

/** What a reviewer sees of a spring that moves a value from `from` to `to`. */
export interface SpringMetrics {
  dampingRatio: number;
  /**
   * Furthest travel past the target, as a fraction of the distance moved (0.12 = 12%); 0 when it
   * does not overshoot.
   */
  overshoot: number;
  /** Times the value swings past its target by more than the rest distance before resting. */
  oscillations: number;
  /**
   * Time (ms) until the spring comes to rest by Motion's rule (|velocity| ≤ restSpeed and
   * |target − value| ≤ restDelta), at 1 ms resolution; null when it does not rest within 20 s.
   */
  settleTime: number | null;
  /**
   * Initial velocity as a multiple of the distance per second (2 = it starts at twice the
   * distance per second); 0 from rest, null when the spring moves no distance.
   */
  initialVelocity: number | null;
}

export interface SpringState {
  value: number;
  /** Units per second. */
  velocity: number;
  done: boolean;
}

const DEFAULT_STIFFNESS = 100;
const DEFAULT_DAMPING = 10;
const DEFAULT_MASS = 1;
const DEFAULT_DURATION = 800;
const DEFAULT_BOUNCE = 0.3;
const REST_SPEED_GRANULAR = 0.01;
const REST_SPEED_DEFAULT = 2;
const REST_DELTA_GRANULAR = 0.005;
const REST_DELTA_DEFAULT = 0.5;
const MIN_DURATION_S = 0.01;
const MAX_DURATION_S = 10;
const MIN_DAMPING = 0.05;
const SAFE_MIN = 0.001;
const ROOT_ITERATIONS = 12;
/** Motion stops evaluating a spring's duration after this long (`maxGeneratorDuration`). */
export const MAX_SPRING_DURATION_MS = 20_000;

const clamp = (min: number, max: number, v: number) => Math.min(Math.max(v, min), max);

/** SwiftUI's bounce → damping ratio, limited at both ends so the spring moves and settles. */
export function bounceToDampingRatio(bounce: number): number {
  return bounce < 0 ? 1 / Math.max(1 + bounce, MIN_DAMPING) : Math.max(1 - bounce, MIN_DAMPING);
}

function approximateRoot(
  envelope: (x: number) => number,
  derivative: (x: number) => number,
  initialGuess: number,
): number {
  let result = initialGuess;
  for (let i = 1; i < ROOT_ITERATIONS; i++) result = result - envelope(result) / derivative(result);
  return result;
}

/**
 * Scales an overdamped spring's undamped frequency so that a negative bounce changes the shape
 * of the curve, not when it arrives (1 at a damping ratio of 1).
 */
function overdampedFreqScale(dampingRatio: number, criticalFreqTime: number): number {
  if (!(dampingRatio > 1)) return 1;
  const root = Math.sqrt(dampingRatio * dampingRatio - 1);
  const slow = dampingRatio - root;
  const fast = dampingRatio + root;
  const target = 2 * root * Math.exp(-criticalFreqTime) * (1 + criticalFreqTime);
  return (
    approximateRoot(
      (ft) => fast * Math.exp(-slow * ft) - slow * Math.exp(-fast * ft) - target,
      (ft) => Math.exp(-fast * ft) - Math.exp(-slow * ft),
      criticalFreqTime,
    ) / criticalFreqTime
  );
}

const angularFreq = (undamped: number, ratio: number) => undamped * Math.sqrt(1 - ratio * ratio);

/** Physics of a duration-based spring (from rest, default mass), as Motion's `findSpring`. */
function findSpring(durationMs: number, bounce: number) {
  const dampingRatio = bounceToDampingRatio(bounce);
  const duration = clamp(MIN_DURATION_S, MAX_DURATION_S, durationMs / 1000);
  let envelope: (f: number) => number;
  let derivative: (f: number) => number;
  if (dampingRatio < 1) {
    envelope = (f) => {
      const decay = f * dampingRatio;
      return SAFE_MIN - (decay / angularFreq(f, dampingRatio)) * Math.exp(-decay * duration);
    };
    derivative = (f) => {
      const decay = f * dampingRatio;
      const e = dampingRatio * dampingRatio * f * f * duration;
      const g = angularFreq(f * f, dampingRatio);
      const factor = -envelope(f) + SAFE_MIN > 0 ? -1 : 1;
      return (factor * -e * Math.exp(-decay * duration)) / g;
    };
  } else {
    envelope = (f) => -SAFE_MIN + Math.exp(-f * duration) * (f * duration + 1);
    derivative = (f) => Math.exp(-f * duration) * (-f * duration * duration);
  }
  const critical = approximateRoot(envelope, derivative, 5 / duration);
  const undamped = critical * overdampedFreqScale(dampingRatio, critical * duration);
  const stiffness = undamped * undamped;
  return {
    stiffness,
    damping: dampingRatio * 2 * Math.sqrt(stiffness),
    duration: duration * 1000,
  };
}

const validPhysics = (v: unknown, canBeZero = false): v is number =>
  typeof v === "number" && (canBeZero ? v >= 0 : v > 0) && v < Infinity;

/** Resolves declared spring options to physics, as Motion's `getSpringOptions` does. */
export function resolveSpring(p: SpringParameters): ResolvedSpring {
  const stiffness = validPhysics(p.stiffness) ? p.stiffness : undefined;
  const damping = validPhysics(p.damping, true) ? p.damping : undefined;
  const mass = validPhysics(p.mass) ? p.mass : undefined;
  let k = stiffness ?? DEFAULT_STIFFNESS;
  let c = damping ?? DEFAULT_DAMPING;
  const m = mass ?? DEFAULT_MASS;
  // Physics options override time options.
  const timeDefined =
    (stiffness ?? damping ?? mass) === undefined &&
    (p.duration !== undefined || p.bounce !== undefined);
  let durationBased = false;
  let duration: number | null = null;
  if (timeDefined) {
    if (p.visualDuration) {
      const ratio = bounceToDampingRatio(p.bounce || 0);
      const root =
        ((2 * Math.PI) / ((p.visualDuration / 1000) * 1.2)) *
        overdampedFreqScale(ratio, (2 * Math.PI) / 1.2);
      k = root * root;
      c = 2 * ratio * Math.sqrt(k);
    } else {
      const found = findSpring(p.duration ?? DEFAULT_DURATION, p.bounce ?? DEFAULT_BOUNCE);
      k = found.stiffness;
      c = found.damping;
      duration = found.duration;
      durationBased = true;
    }
    if (!validPhysics(k) || !validPhysics(c, true)) {
      k = DEFAULT_STIFFNESS;
      c = DEFAULT_DAMPING;
    }
  }
  return {
    stiffness: k,
    damping: c,
    mass: m,
    dampingRatio: c / (2 * Math.sqrt(k * m)),
    timeDefined,
    durationBased,
    duration: durationBased ? duration : null,
  };
}

/** Rest thresholds Motion uses for a spring moving `delta` units (granular below 5 units). */
export function restThresholds(
  p: Pick<SpringParameters, "restDelta" | "restSpeed">,
  delta: number,
): { restDelta: number; restSpeed: number } {
  const granular = Math.abs(delta) < 5;
  return {
    restSpeed: p.restSpeed || (granular ? REST_SPEED_GRANULAR : REST_SPEED_DEFAULT),
    restDelta: p.restDelta || (granular ? REST_DELTA_GRANULAR : REST_DELTA_DEFAULT),
  };
}

/**
 * The spring's state at a time (ms) as it moves a value from `from` to `to`, starting at
 * `velocity` units per second (ignored by duration-based springs, which start from rest).
 */
export function springResponse(
  params: SpringParameters,
  from: number,
  to: number,
  velocity = params.velocity ?? 0,
): (t: number) => SpringState {
  const r = resolveSpring(params);
  const { restDelta, restSpeed } = restThresholds(params, to - from);
  const delta = to - from;
  const v0 = r.durationBased ? 0 : -(velocity / 1000) || 0;
  const undamped = Math.sqrt(r.stiffness / r.mass) / 1000;
  const ratio = r.dampingRatio;
  const decay = ratio * undamped;
  let position: (t: number) => number;
  let speed: (t: number) => number;
  if (ratio < 1) {
    const w = angularFreq(undamped, ratio);
    const A = (v0 + decay * delta) / w;
    const sinC = decay * A + delta * w;
    const cosC = decay * delta - A * w;
    position = (t) => to - Math.exp(-decay * t) * (A * Math.sin(w * t) + delta * Math.cos(w * t));
    speed = (t) => Math.exp(-decay * t) * (sinC * Math.sin(w * t) + cosC * Math.cos(w * t));
  } else if (ratio === 1) {
    const C = v0 + undamped * delta;
    position = (t) => to - Math.exp(-undamped * t) * (delta + C * t);
    speed = (t) => Math.exp(-undamped * t) * (undamped * C * t - v0);
  } else {
    const damped = undamped * Math.sqrt(ratio * ratio - 1);
    const slow = decay - damped;
    const fast = decay + damped;
    // Motion's non-physical limit for stiff, physics-defined overdamped springs.
    const limit = damped < 1 || r.timeDefined ? Infinity : 300 / damped;
    const decayAt = (rate: number, t: number) =>
      Math.exp(t > limit ? (decay - rate) * limit - decay * t : -rate * t);
    const P = (v0 + decay * delta) / damped;
    const S = (delta + P) / 2;
    const F = (delta - P) / 2;
    position = (t) => to - S * decayAt(slow, t) - F * decayAt(fast, t);
    speed = (t) => slow * S * decayAt(slow, t) + fast * F * decayAt(fast, t);
  }
  return (t) => {
    const value = position(t);
    const v = speed(t) * 1000;
    const done = r.durationBased
      ? t >= (r.duration ?? 0)
      : Math.abs(v) <= restSpeed && Math.abs(to - value) <= restDelta;
    return { value: done ? to : value, velocity: v, done };
  };
}

/**
 * Overshoot, oscillations, settle time and initial velocity of a spring moving a value from
 * `from` to `to` (Motion springs non-numeric values, such as colours, over 0..100).
 */
export function springMetrics(params: SpringParameters, from = 0, to = 100): SpringMetrics {
  const r = resolveSpring(params);
  const delta = to - from;
  const at = springResponse(params, from, to);
  const { restDelta } = restThresholds(params, delta);
  const sign = Math.sign(delta) || 1;
  let overshoot = 0;
  let oscillations = 0;
  let side = 0;
  let settleTime: number | null = null;
  for (let t = 0; t <= MAX_SPRING_DURATION_MS; t++) {
    const s = at(t);
    if (s.done) {
      settleTime = t;
      break;
    }
    const past = (s.value - to) * sign;
    if (delta !== 0) overshoot = Math.max(overshoot, past / Math.abs(delta));
    if (Math.abs(s.value - to) > restDelta) {
      const now = past > 0 ? 1 : -1;
      if (now > 0 && side < 0) oscillations++;
      side = now;
    }
  }
  const velocity = r.durationBased ? 0 : (params.velocity ?? 0);
  return {
    dampingRatio: round(r.dampingRatio, 4),
    overshoot: round(overshoot, 4),
    oscillations,
    settleTime,
    initialVelocity: delta === 0 ? null : round(velocity / delta, 4) || 0,
  };
}

/**
 * Normalized progress ((value − from) / (to − from)) at `count` evenly spaced times over the
 * spring's settle time, for curve display and comparison. Null when it never rests.
 */
export function springEasingSamples(
  params: SpringParameters,
  from = 0,
  to = 100,
  count = 65,
): number[] | null {
  const metrics = springMetrics(params, from, to);
  if (metrics.settleTime === null || to === from) return null;
  const at = springResponse(params, from, to);
  const out: number[] = [];
  for (let i = 0; i < count; i++) {
    const t = (metrics.settleTime * i) / (count - 1);
    out.push(round((at(t).value - from) / (to - from), 6));
  }
  out[count - 1] = 1;
  return out;
}

/** A short description of a declared spring: `spring(stiffness 300, damping 15)`. */
export function describeSpring(p: SpringParameters): string {
  const parts: string[] = [];
  const num = (v: number) => String(round(v, 3));
  if (p.stiffness !== undefined) parts.push(`stiffness ${num(p.stiffness)}`);
  if (p.damping !== undefined) parts.push(`damping ${num(p.damping)}`);
  if (p.mass !== undefined) parts.push(`mass ${num(p.mass)}`);
  if (p.bounce !== undefined) parts.push(`bounce ${num(p.bounce)}`);
  if (p.visualDuration !== undefined) parts.push(`visualDuration ${num(p.visualDuration)}ms`);
  if (p.duration !== undefined) parts.push(`duration ${num(p.duration)}ms`);
  if (p.velocity) parts.push(`velocity ${num(p.velocity)}/s`);
  return `spring(${parts.join(", ")})`;
}

function round(n: number, digits: number): number {
  const f = 10 ** digits;
  return Math.round(n * f) / f;
}
