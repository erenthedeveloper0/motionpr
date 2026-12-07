import { describe, expect, it } from "vitest";
import { spring } from "motion";
import { springResponse } from "@motionpr/core";
import { cssPropertyOf, layoutTransform, sampleValue, springOptions } from "../src/index.ts";

describe("Motion's spring, as MotionPR resolves it", () => {
  it("matches Motion's own spring generator", () => {
    const cases = [
      { stiffness: 300, damping: 15 },
      { stiffness: 100, damping: 10, mass: 2 },
      { stiffness: 3000, damping: 500 },
      { bounce: 0.4, visualDuration: 0.5 },
      { bounce: -0.5, visualDuration: 0.4 },
      { duration: 800, bounce: 0.25 },
      { stiffness: 300, damping: 15, velocity: 800 },
    ];
    for (const c of cases) {
      for (const [from, to] of [
        [0, 200],
        [1, 0.5],
      ] as const) {
        const generator = spring({ ...c, keyframes: [from, to] } as never) as unknown as {
          next(t: number): { value: number; done: boolean };
        };
        const ours = springResponse(
          { ...c, ...(c.visualDuration ? { visualDuration: c.visualDuration * 1000 } : {}) },
          from,
          to,
        );
        for (let t = 0; t <= 2500; t += 13) {
          const a = generator.next(t);
          const b = ours(t);
          expect(b.value, `${JSON.stringify(c)} ${from}→${to} at ${t}ms`).toBeCloseTo(a.value, 9);
          expect(b.done).toBe(a.done);
        }
      }
    }
  });
});

describe("Motion adapter: reading Motion's options", () => {
  it("maps Motion value names to CSS properties", () => {
    expect(["x", "scale", "rotateY", "transform"].map(cssPropertyOf)).toEqual(
      Array(4).fill("transform"),
    );
    expect(cssPropertyOf("backgroundColor")).toBe("background-color");
    expect(cssPropertyOf("originX")).toBe("transform-origin");
    expect(cssPropertyOf("pathLength")).toBe("stroke-dasharray");
    expect(cssPropertyOf("pathOffset")).toBe("stroke-dashoffset");
    expect(cssPropertyOf("attrX")).toBe("attr:x");
    expect(cssPropertyOf("--accent")).toBe("--accent");
  });

  it("reads a spring's declaration, in ms, with the numbers it moves between", () => {
    expect(
      springOptions({
        type: Object.assign(() => undefined, { applyToOptions: () => undefined }),
        bounce: 0.3,
        visualDuration: 0.5,
        velocity: 0,
        keyframes: [0, 200],
      }),
    ).toEqual({ bounce: 0.3, visualDuration: 500, from: 0, to: 200 });
    expect(springOptions({ type: "spring", stiffness: 300, keyframes: ["#f00", "#00f"] })).toEqual({
      stiffness: 300,
    });
    expect(springOptions({ type: "keyframes", duration: 300 })).toBeNull();
  });

  it("reads a spring Motion traced into an easing from its curve key", () => {
    // Motion keeps `stiffness,damping,mass,duration,bounce,visualDuration,restDelta,restSpeed`.
    expect(springOptions({ curve: "300,15,,,,,,", duration: 800, keyframes: [0, 120] })).toEqual({
      stiffness: 300,
      damping: 15,
      from: 0,
      to: 120,
    });
    expect(springOptions({ curve: ",,,,0.25,0.4,,", keyframes: [0, 200] })).toMatchObject({
      bounce: 0.25,
      visualDuration: 400,
    });
  });
});

describe("Motion adapter: sampling without side effects", () => {
  const linear = { next: (t: number) => ({ value: t / 10, done: t >= 1000 }) };
  const reversed = { next: (t: number) => ({ value: 100 - t / 10, done: t >= 1000 }) };
  const base = {
    generator: linear,
    calculatedDuration: 1000,
    totalDuration: 1000,
    resolvedDuration: 1000,
  };

  it("uses sampleTime when Motion 15 has it", () => {
    expect(sampleValue({ sampleTime: (t: number) => t * 2 }, 21)).toBe(42);
  });

  it("follows Motion's frame step: delay, final keyframe, repeats", () => {
    const a = { ...base, options: { keyframes: [0, 100], delay: 200 } };
    expect(sampleValue(a, 100)).toBe(0);
    expect(sampleValue(a, 700)).toBe(50);
    expect(sampleValue(a, 5000)).toBe(100);
    const loop = {
      ...base,
      totalDuration: 3000,
      options: { keyframes: [0, 100], repeat: 2, repeatType: "reverse" },
    };
    expect(sampleValue(loop, 250)).toBe(25);
    // The second iteration runs backwards.
    expect(sampleValue(loop, 1250)).toBe(75);
    expect(sampleValue(loop, 2250)).toBe(25);
    const mirror = {
      ...base,
      mirroredGenerator: reversed,
      totalDuration: 2000,
      options: { keyframes: [0, 100], repeat: 1, repeatType: "mirror" },
    };
    expect(sampleValue(mirror, 1250)).toBe(75);
    // An odd number of reverse repeats ends on the first keyframe.
    expect(
      sampleValue(
        {
          ...loop,
          totalDuration: 2000,
          options: { keyframes: [0, 100], repeat: 1, repeatType: "reverse" },
        },
        9000,
      ),
    ).toBe(0);
  });

  it("maps non-numeric values through Motion's mixer", () => {
    const a = { ...base, mixKeyframes: (v: number) => `${v}%`, options: { keyframes: [0, 100] } };
    expect(sampleValue(a, 500)).toBe("50%");
  });
});

describe("Motion adapter: layout boxes", () => {
  const model = {
    to: { x: { min: 100, max: 400 }, y: { min: 80, max: 110 } },
    // At progress 0 the box was x 0..100.
    edges: [-100, -300, 0, 0] as [number, number, number, number],
  };

  it("renders the start box at 0, the end box at 1 and their mix between", () => {
    expect(layoutTransform(model, 1)).toEqual({ tx: 0, ty: 0, sx: 1, sy: 1 });
    expect(layoutTransform(model, 0)).toEqual({ tx: -200, ty: 0, sx: 0.333333, sy: 1 });
    const mid = layoutTransform(model, 0.5);
    // x 50..250: centre 150 against 250, width 200 against 300.
    expect(mid).toEqual({ tx: -100, ty: 0, sx: 0.666667, sy: 1 });
  });
});
