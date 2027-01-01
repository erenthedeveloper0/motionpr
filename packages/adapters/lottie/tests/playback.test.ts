import type { AnimationItem, LottiePlayer } from "lottie-web";
import { describe, expect, expectTypeOf, it } from "vitest";
import {
  frameAt,
  motionprLottie,
  type LottieAnimationLike,
  type LottiePlayerLike,
  type Playback,
} from "../src/index.ts";

/** 30 frames at 30 per second, from the start, once. */
const playback = (over: Partial<Playback> = {}): Playback => ({
  start: 1000,
  from: 0,
  rate: 0.03,
  first: 0,
  total: 30,
  iterations: 1,
  stopped: null,
  ...over,
});

describe("frameAt", () => {
  it("counts frames from the start and stops on the last one", () => {
    const p = playback();
    expect(frameAt(p, 0)).toBe(0);
    expect(frameAt(p, 1500)).toBeCloseTo(15);
    // lottie-web ends one frame before the length of the file.
    expect(frameAt(p, 2000)).toBe(29);
    expect(frameAt(p, 9000)).toBe(29);
  });

  it("starts over as often as the part plays", () => {
    const p = playback({ iterations: 3 });
    expect(frameAt(p, 2500)).toBeCloseTo(15);
    // Between two rounds the last frame goes on to its end.
    expect(frameAt(p, 1990)).toBeCloseTo(29.7);
    expect(frameAt(p, 2990)).toBeCloseTo(29.7);
    expect(frameAt(p, 3990)).toBe(29);
    expect(frameAt(playback({ iterations: Infinity }), 61_500)).toBeCloseTo(15);
  });

  it("plays backwards down to the first frame", () => {
    const p = playback({ rate: -0.03, from: 29 });
    expect(frameAt(p, 1000)).toBe(29);
    expect(frameAt(p, 1500)).toBeCloseTo(14);
    expect(frameAt(p, 5000)).toBe(0);
  });

  it("begins in the middle, and stays where it was stopped", () => {
    expect(frameAt(playback({ from: 20 }), 1100)).toBeCloseTo(23);
    expect(frameAt(playback({ stopped: 1400 }), 1900)).toBeCloseTo(12);
    expect(frameAt(playback({ from: 29 }), 1000)).toBe(29);
  });
});

describe("motionprLottie outside a browser", () => {
  it("does nothing, whatever it is given", () => {
    const handle = motionprLottie.register({} as never);
    expect(handle.active).toBe(false);
    expect(handle.getDiagnostics()).toEqual([]);
    expect(motionprLottie.attach({} as never).active).toBe(false);
    expect(motionprLottie.isActive()).toBe(false);
    handle.dispose();
  });
});

describe("types", () => {
  it("takes what lottie-web's own declarations call the player and an animation", () => {
    // (`pnpm typecheck` is what fails here: LottiePlayer does not declare every method it has.)
    expectTypeOf<LottiePlayer>().toExtend<LottiePlayerLike>();
    expectTypeOf<AnimationItem>().toExtend<LottieAnimationLike>();
  });
});
