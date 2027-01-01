/**
 * How fast a scroller moved, from its samples. The comparison's metrics, the reduced-motion audit
 * and the charts of the report all derive speeds here, so they never disagree about one scroll.
 * Browser-safe: the report viewer imports it.
 */
import type { ScrollSample } from "./schema/capture.ts";

/** Position changes up to this (px) are rounding, not movement. */
export const MOVE_EPSILON = 0.01;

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
export function onEngineClock(s: readonly ScrollSample[], from: number): readonly ScrollSample[] {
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

/**
 * Shortest interval (ms) a velocity is derived over. Scroll engines move once per frame, and
 * Firefox and WebKit report time in whole milliseconds, so two samples can be 1 ms apart with a
 * whole frame's movement between them: their quotient is noise, not speed (WebKit showed
 * "78 px/ms"). Each velocity spans at least three quarters of a 60 Hz frame.
 */
export const MIN_VELOCITY_INTERVAL_MS = 12;

/** Velocities (px/ms, signed) along samples of a movement, each over at least that interval. */
export function velocities(samples: readonly ScrollSample[]): { t: number; v: number }[] {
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
 * Velocities (px/ms, signed) of a scroll, from its first new position on. How long the step to that
 * position took is unknown (the rest sample before it is re-stamped to the window's origin), so a
 * jump has none.
 */
export function scrollVelocities(samples: readonly ScrollSample[]): { t: number; v: number }[] {
  const first = samples.findIndex(
    (p, i) => i > 0 && Math.abs(p.animatedScroll - samples[i - 1]!.animatedScroll) > MOVE_EPSILON,
  );
  return first < 1 ? [] : velocities(onEngineClock(samples, first).slice(first));
}
