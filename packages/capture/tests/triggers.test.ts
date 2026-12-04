import { describe, expect, it } from "vitest";
import { CAUSE_TOLERANCE_MS, earliestCaused, frameAtOrBefore } from "../src/agent/triggers.ts";

describe("frameAtOrBefore", () => {
  it("finds the last frame that began at or before a time", () => {
    const frames = [100, 133, 166, 200];
    expect(frameAtOrBefore(frames, 150)).toBe(133);
    expect(frameAtOrBefore(frames, 166)).toBe(166);
    expect(frameAtOrBefore(frames, 1000)).toBe(200);
  });

  it("is null when no remembered frame is that early", () => {
    expect(frameAtOrBefore([100, 133], 99)).toBeNull();
    expect(frameAtOrBefore([], 50)).toBeNull();
  });
});

describe("earliestCaused", () => {
  // CI run 47375254224, Firefox, the React + GSAP example's "work" scenario: GSAP dated the first
  // tween of the stagger a click started to its last frame, 19 ms before the click (the next
  // frame was late). It was left out as an animation of the previous state: "Removed", critical,
  // and the three later starts of the stagger 80 ms earlier.
  const click = 5000;
  const gsapStart = click - 19;

  it("keeps an animation an engine dated to the last frame before the interaction", () => {
    // The agent's frame callback runs before GSAP's ticker in the same frame.
    const trigger = { time: click, frame: gsapStart - 0.4 };
    expect(gsapStart).toBeGreaterThanOrEqual(earliestCaused(trigger));
    // Anime.js dates it to its engine's last tick, snapped to its frame grid (120 fps by default).
    expect(trigger.frame - 8).toBeGreaterThanOrEqual(earliestCaused(trigger));
  });

  it("still leaves out what began more than a frame before that frame", () => {
    // A spinner from page load, or an intro that played before the interaction.
    const trigger = { time: click, frame: click - 19 };
    expect(click - 300).toBeLessThan(earliestCaused(trigger));
    expect(click - 19 - CAUSE_TOLERANCE_MS - 1).toBeLessThan(earliestCaused(trigger));
  });

  it("at 60 Hz, allows at most a frame more than a 60 Hz frame before the interaction", () => {
    // Input usually arrives a few milliseconds into a frame.
    expect(earliestCaused({ time: click, frame: click - 4 })).toBe(click - 4 - CAUSE_TOLERANCE_MS);
    expect(earliestCaused({ time: click, frame: click - 16 })).toBe(
      click - 16 - CAUSE_TOLERANCE_MS,
    );
    // Before the agent saw any frame (just after navigation) only the interaction is known.
    expect(earliestCaused({ time: click, frame: null })).toBe(click - CAUSE_TOLERANCE_MS);
  });
});
