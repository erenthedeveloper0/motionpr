/**
 * How early motion an interaction caused can be dated.
 *
 * Engines date a new animation to the last frame they drew, not to the moment it was created:
 * GSAP adds a tween at its timeline's playhead, which moves once per frame, and Anime.js starts a
 * timer at its engine's last tick (snapped to its frame grid, so up to a few ms earlier still).
 * Input usually reaches the page just after a frame, so that is a few milliseconds before the
 * interaction. When the next frame is late (a busy CI machine), the interaction comes further into
 * the frame: in headless Firefox in CI, a tween a click started was dated 19 ms before the click
 * and left out of the checkpoint as an animation of the previous state, so two runs of one build
 * disagreed (_Removed_, critical, and every later start of its stagger 80 ms earlier). The
 * agent's frame callback runs before the page's, so an engine's last frame is never earlier than
 * the last frame the agent saw before the interaction.
 */

/** Frames remembered to find the last one before an interaction (≈ 0.25 s at 60 Hz). */
export const RECENT_FRAMES = 16;

/** How much earlier than its frame an engine may date a new animation: one 60 Hz frame. */
export const CAUSE_TOLERANCE_MS = 17;

/** The latest of the ascending `frames` at or before `time`, or null when there is none. */
export function frameAtOrBefore(frames: readonly number[], time: number): number | null {
  for (let i = frames.length - 1; i >= 0; i--) if (frames[i]! <= time) return frames[i]!;
  return null;
}

/**
 * The earliest time motion caused by an interaction at `time` can be dated: a 60 Hz frame before
 * the interaction or before the last frame drawn before it (`frame`), whichever is earlier.
 * Anything that began earlier belongs to the state before the interaction.
 */
export function earliestCaused(trigger: { time: number; frame: number | null }): number {
  return Math.min(trigger.time, trigger.frame ?? trigger.time) - CAUSE_TOLERANCE_MS;
}
