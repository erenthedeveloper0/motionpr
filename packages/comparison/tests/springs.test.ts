import { describe, expect, it } from "vitest";
import {
  resolveSpring,
  springMetrics,
  type AnimationRecord,
  type SpringParameters,
  type SpringRecord,
} from "@motionpr/core";
import { compareMatchedAnimation, springChanges } from "../src/index.ts";
import { anim, config } from "./helpers.ts";

function spring(declared: SpringParameters, from = 0, to = 200): SpringRecord {
  const r = resolveSpring(declared);
  const m = springMetrics(declared, from, to);
  return {
    declared,
    from,
    to,
    stiffness: r.stiffness,
    damping: r.damping,
    mass: r.mass,
    dampingRatio: m.dampingRatio,
    durationBased: r.durationBased,
    overshoot: m.overshoot,
    oscillations: m.oscillations,
    settleTime: m.settleTime,
    initialVelocity: m.initialVelocity,
  };
}

const springy = (declared: SpringParameters, duration = 800): AnimationRecord => ({
  ...anim({ type: "custom", name: "x", duration, easing: "linear" }),
  source: "motion",
  spring: spring(declared),
});

const compare = (b: AnimationRecord, c: AnimationRecord) =>
  compareMatchedAnimation(
    { baseline: b, candidate: c, method: "exact", confidence: "high", notes: [] },
    config(),
  );

describe("spring comparison", () => {
  it("names an overshoot that appears, with the option that caused it", () => {
    const changes = springChanges(
      springy({ stiffness: 500, damping: 60 }),
      springy({ stiffness: 500, damping: 20 }),
      config(),
    );
    const overshoot = changes.find((c) => c.kind === "easing")!;
    expect(overshoot).toMatchObject({ rule: "spring", before: 0, unit: "%", severity: "warning" });
    expect(overshoot.message).toMatch(
      /^Spring now overshoots its target by \d+(\.\d)?% of the distance \(was 0%\); swings past it 2× \(was 0×\) \(damping 60 → 20\)$/,
    );
  });

  it("names an overshoot that goes, and one that grows", () => {
    const gone = springChanges(
      springy({ bounce: 0.4, visualDuration: 400 }),
      springy({ bounce: 0, visualDuration: 400 }),
      config(),
    );
    expect(gone.find((c) => c.kind === "easing")!.message).toMatch(
      /^Spring no longer overshoots its target \(was 9\.5% of the distance\)/,
    );
    const grown = springChanges(
      springy({ stiffness: 300, damping: 15 }),
      springy({ stiffness: 300, damping: 8 }),
      config(),
    );
    expect(grown.find((c) => c.kind === "easing")!.message).toMatch(
      /^Spring overshoot 22\.1% → \d+(\.\d)?% of the distance/,
    );
  });

  it("names a later rest and another initial velocity", () => {
    const later = springChanges(
      springy({ duration: 400, bounce: 0 }),
      springy({ duration: 700, bounce: 0 }),
      config(),
    );
    expect(later).toEqual([
      expect.objectContaining({
        kind: "duration",
        rule: "spring",
        before: 400,
        after: 700,
        delta: 300,
        severity: "warning",
        message: "Spring settles 300ms later (400ms → 700ms) (duration 400ms → 700ms)",
      }),
    ]);
    const faster = springChanges(
      springy({ stiffness: 200, damping: 20 }),
      springy({ stiffness: 200, damping: 20, velocity: 1000 }),
      config(),
    );
    expect(faster.find((c) => c.unit === "×distance/s")).toMatchObject({
      before: 0,
      after: 5,
      severity: "warning",
    });
  });

  it("finds nothing between equivalent springs", () => {
    const a = springy({ stiffness: 300, damping: 15 });
    expect(springChanges(a, springy({ stiffness: 300, damping: 15 }), config())).toEqual([]);
    expect(compare(a, springy({ stiffness: 300, damping: 15 }, 850)).changes).toEqual([]);
  });

  it("replaces the duration and easing changes of two springs, and follows its severity rule", () => {
    const b = springy({ stiffness: 300, damping: 15 }, 800);
    const c = springy({ stiffness: 300, damping: 8 }, 1500);
    const result = compare(b, c);
    expect(result.changes.every((ch) => ch.rule === "spring")).toBe(true);
    expect(result.changes.map((ch) => ch.kind).sort()).toEqual(["duration", "easing"]);
    const off = compareMatchedAnimation(
      { baseline: b, candidate: c, method: "exact", confidence: "high", notes: [] },
      config({ severity: { spring: "off" } }),
    );
    expect(off.changes).toEqual([]);
    // A tween that becomes a spring is still an easing change.
    const tween = anim({ type: "custom", name: "x", duration: 800, easing: "ease-out" });
    expect(compare(tween, c).changes.some((ch) => ch.rule === "easing")).toBe(true);
  });
});
