import { describe, expect, it } from "vitest";
import {
  bounceToDampingRatio,
  describeSpring,
  resolveSpring,
  restThresholds,
  springEasingSamples,
  springMetrics,
  springResponse,
} from "../src/index.ts";

describe("spring physics (Motion's resolution)", () => {
  it("resolves physics options and defaults", () => {
    expect(resolveSpring({ stiffness: 300, damping: 15 })).toMatchObject({
      stiffness: 300,
      damping: 15,
      mass: 1,
      timeDefined: false,
      durationBased: false,
      duration: null,
    });
    expect(resolveSpring({}).dampingRatio).toBeCloseTo(10 / (2 * Math.sqrt(100)), 6);
    // Physics options win over time options; invalid physics fall back to the defaults.
    expect(resolveSpring({ stiffness: 200, bounce: 0.5 }).timeDefined).toBe(false);
    expect(resolveSpring({ stiffness: -1, damping: Number.NaN }).stiffness).toBe(100);
  });

  it("maps bounce to a damping ratio like SwiftUI, limited at both ends", () => {
    expect(bounceToDampingRatio(0)).toBe(1);
    expect(bounceToDampingRatio(0.25)).toBe(0.75);
    expect(bounceToDampingRatio(1)).toBe(0.05);
    expect(bounceToDampingRatio(-0.5)).toBe(2);
    expect(resolveSpring({ bounce: 0.4, visualDuration: 500 }).dampingRatio).toBeCloseTo(0.6, 6);
  });

  it("resolves a duration-based spring that ends at its duration from rest", () => {
    const r = resolveSpring({ duration: 800, bounce: 0.25 });
    expect(r).toMatchObject({ timeDefined: true, durationBased: true, duration: 800 });
    const m = springMetrics({ duration: 800, bounce: 0.25, velocity: 500 }, 0, 100);
    expect(m.settleTime).toBe(800);
    // A duration-based spring ignores the velocity it inherits.
    expect(m.initialVelocity).toBe(0);
  });

  it("follows the closed-form responses at both ends", () => {
    for (const p of [
      { stiffness: 300, damping: 15 },
      { stiffness: 200, damping: 2 * Math.sqrt(200) },
      { stiffness: 500, damping: 60 },
    ]) {
      const at = springResponse(p, 20, 220);
      expect(at(0).value).toBeCloseTo(20, 9);
      expect(at(0).velocity).toBeCloseTo(0, 9);
      expect(at(5000).value).toBe(220);
      expect(at(5000).done).toBe(true);
    }
  });

  it("measures overshoot as the underdamped formula predicts", () => {
    const zeta = 15 / (2 * Math.sqrt(300));
    const expected = Math.exp((-zeta * Math.PI) / Math.sqrt(1 - zeta * zeta));
    const m = springMetrics({ stiffness: 300, damping: 15 }, 0, 200);
    expect(m.overshoot).toBeCloseTo(expected, 3);
    expect(m.oscillations).toBe(2);
    expect(m.dampingRatio).toBeCloseTo(zeta, 4);
    expect(springMetrics({ stiffness: 500, damping: 60 }, 0, 200)).toMatchObject({
      overshoot: 0,
      oscillations: 0,
    });
  });

  it("settles by Motion's rest thresholds, scaled to the distance", () => {
    expect(restThresholds({}, 200)).toEqual({ restDelta: 0.5, restSpeed: 2 });
    expect(restThresholds({}, 0.5)).toEqual({ restDelta: 0.005, restSpeed: 0.01 });
    expect(restThresholds({ restDelta: 1, restSpeed: 5 }, 0.5)).toEqual({
      restDelta: 1,
      restSpeed: 5,
    });
    const near = springMetrics({ stiffness: 300, damping: 15 }, 0, 200).settleTime!;
    const loose = springMetrics(
      { stiffness: 300, damping: 15, restDelta: 5, restSpeed: 50 },
      0,
      200,
    ).settleTime!;
    expect(loose).toBeLessThan(near);
    // Undamped springs never rest.
    expect(springMetrics({ stiffness: 100, damping: 0 }, 0, 100).settleTime).toBeNull();
  });

  it("normalizes the initial velocity by the distance", () => {
    expect(
      springMetrics({ stiffness: 200, damping: 20, velocity: 1200 }, 80, 200).initialVelocity,
    ).toBe(10);
    expect(springMetrics({ stiffness: 200, damping: 20 }, 80, 200).initialVelocity).toBe(0);
    expect(
      springMetrics({ stiffness: 200, damping: 20, velocity: 10 }, 5, 5).initialVelocity,
    ).toBeNull();
  });

  it("samples the normalized curve over the settle time", () => {
    const samples = springEasingSamples({ stiffness: 300, damping: 15 }, 80, 240)!;
    expect(samples).toHaveLength(65);
    expect(samples[0]).toBe(0);
    expect(samples.at(-1)).toBe(1);
    expect(Math.max(...samples)).toBeCloseTo(1.221, 2);
    expect(springEasingSamples({ stiffness: 100, damping: 0 })).toBeNull();
  });

  it("describes a declaration in the order Motion takes it", () => {
    expect(describeSpring({ stiffness: 300, damping: 15 })).toBe(
      "spring(stiffness 300, damping 15)",
    );
    expect(describeSpring({ bounce: 0.25, visualDuration: 400, velocity: 1200 })).toBe(
      "spring(bounce 0.25, visualDuration 400ms, velocity 1200/s)",
    );
  });
});
