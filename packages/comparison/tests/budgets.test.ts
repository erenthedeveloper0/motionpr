import { describe, expect, it } from "vitest";
import { budgetsConfigSchema, type AnimationRecord, type BudgetsConfig } from "@motionpr/core";
import { budgetExitCode, checkBudgets } from "../src/budgets.ts";
import { anim, bundle, checkpoint, scenario } from "./helpers.ts";

const budgets = (b: BudgetsConfig) => budgetsConfigSchema.parse(b);
const one = (animations: AnimationRecord[], label = "open", over = {}) =>
  bundle([scenario("menu", [checkpoint(label, animations, over)])]);

function withTrack(record: AnimationRecord, property: string, from: string, to: string) {
  return { ...record, properties: [{ property, keyframes: [], from, to }] };
}

describe("checkBudgets", () => {
  it("returns null when no budget is configured", () => {
    expect(checkBudgets(one([anim()]), budgets({}))).toBeNull();
    expect(checkBudgets(one([anim()]), budgets({ failOn: "info", severity: {} }))).toBeNull();
  });

  describe("max-duration", () => {
    it("measures from the checkpoint's origin to the end of the last finite animation", () => {
      const result = checkBudgets(
        one([
          anim({ key: "test-id:a", start: 16, duration: 300 }),
          anim({ key: "test-id:b", start: 16, delay: 200, duration: 600 }),
        ]),
        budgets({ maxDuration: 500 }),
      )!;
      expect(result.status).toBe("failed");
      expect(result.findings).toHaveLength(1);
      expect(result.findings[0]).toMatchObject({
        rule: "max-duration",
        severity: "warning",
        scenario: "menu@default",
        checkpoint: "open",
        element: "test-id:b",
        value: "816ms",
        allowed: "at most 500ms",
        time: 816,
      });
      expect(result.findings[0]!.message).toContain("after the triggering step");
      expect(budgetExitCode(result)).toBe(1);
    });

    it("passes within the ceiling plus the duration tolerance", () => {
      const result = checkBudgets(
        one([anim({ start: 0, duration: 501 })]),
        budgets({ maxDuration: 500 }),
      )!;
      expect(result.status).toBe("passed");
      expect(result.findings).toEqual([]);
      expect(result.rules).toEqual(["max-duration"]);
      expect(budgetExitCode(result)).toBe(0);
    });

    it("leaves loops, scroll-linked and instant animations out", () => {
      const loop = anim({ key: "test-id:spinner", duration: 2000, iterations: "infinite" });
      const scroll: AnimationRecord = {
        ...anim({ key: "test-id:parallax", duration: 5000 }),
        timeline: "scroll",
      };
      const instant = anim({ key: "test-id:set", duration: 0 });
      const result = checkBudgets(one([loop, scroll, instant]), budgets({ maxDuration: 100 }))!;
      expect(result.findings).toEqual([]);
    });

    it("applies the last matching override, and null lifts the ceiling", () => {
      const capture = bundle([
        scenario("intro", [checkpoint("load", [anim({ duration: 1500 })])]),
        scenario("menu", [
          checkpoint("open", [anim({ duration: 400 })]),
          checkpoint("close", [anim({ duration: 400 })]),
        ]),
      ]);
      const result = checkBudgets(
        capture,
        budgets({
          maxDuration: 300,
          overrides: [
            { scenarios: ["intro"], maxDuration: 2000 },
            { scenarios: ["me*"], checkpoints: ["open"], maxDuration: 500 },
            { checkpoints: ["clo?e"], maxDuration: null },
          ],
        }),
      )!;
      expect(result.findings).toEqual([]);
      const strict = checkBudgets(
        capture,
        budgets({ overrides: [{ scenarios: ["menu"], maxDuration: 350 }] }),
      )!;
      expect(strict.findings.map((f) => `${f.scenario}/${f.checkpoint}`)).toEqual([
        "menu@default/open",
        "menu@default/close",
      ]);
    });
  });

  describe("max-concurrent", () => {
    it("counts elements, not animations, moving at the same moment", () => {
      const result = checkBudgets(
        one([
          anim({ key: "test-id:a", name: "transform", duration: 400 }),
          anim({ key: "test-id:a", name: "opacity", duration: 400 }),
          anim({ key: "test-id:b", duration: 400 }),
        ]),
        budgets({ maxConcurrent: 2 }),
      )!;
      expect(result.findings).toEqual([]);
    });

    it("reports the peak, when it happens and which elements take part", () => {
      const result = checkBudgets(
        one([
          anim({ key: "test-id:a", start: 0, duration: 300 }),
          anim({ key: "test-id:b", start: 100, duration: 300 }),
          anim({ key: "test-id:c", start: 200, duration: 300 }),
          anim({ key: "test-id:d", start: 450, duration: 100 }),
        ]),
        budgets({ maxConcurrent: 2 }),
      )!;
      expect(result.findings).toHaveLength(1);
      expect(result.findings[0]).toMatchObject({
        rule: "max-concurrent",
        value: "3 elements",
        allowed: "at most 2",
        time: 200,
      });
      expect(result.findings[0]!.message).toContain("test-id:a, test-id:b and test-id:c");
    });

    it("does not count a stagger whose members follow one another", () => {
      const result = checkBudgets(
        one(
          [0, 1, 2, 3].map((i) =>
            anim({ key: `test-id:item-${i}`, start: 0, delay: i * 200, duration: 200 }),
          ),
        ),
        budgets({ maxConcurrent: 1 }),
      )!;
      expect(result.findings).toEqual([]);
    });

    it("keeps loops moving until the end of the window", () => {
      const result = checkBudgets(
        one(
          [
            anim({ key: "test-id:spinner", duration: 100, iterations: "infinite" }),
            anim({ key: "test-id:panel", start: 400, duration: 100 }),
          ],
          "open",
          { window: { origin: "trigger", latency: 0, end: 600, capped: false } },
        ),
        budgets({ maxConcurrent: 1 }),
      )!;
      expect(result.findings[0]).toMatchObject({ value: "2 elements", time: 400 });
    });
  });

  describe("duration", () => {
    it("allows durations from a list within the tolerance", () => {
      const result = checkBudgets(
        one([anim({ duration: 200 }), anim({ key: "test-id:b", duration: 320.4 })]),
        budgets({ durations: [200, 320] }),
      )!;
      expect(result.findings).toEqual([]);
    });

    it("names tokens and the nearest one, grouping properties of one element", () => {
      const result = checkBudgets(
        one([
          anim({ key: "test-id:card", name: "transform", props: ["transform"], duration: 250 }),
          anim({ key: "test-id:card", name: "opacity", props: ["opacity"], duration: 250 }),
        ]),
        budgets({ durations: { fast: 200, base: 320 } }),
      )!;
      expect(result.findings).toHaveLength(1);
      expect(result.findings[0]).toMatchObject({
        rule: "duration",
        element: "test-id:card",
        properties: ["transform", "opacity"],
        value: "250ms",
        allowed: "fast or base",
      });
      expect(result.findings[0]!.animations).toHaveLength(2);
      expect(result.findings[0]!.message).toBe(
        "test-id:card animates transform and opacity for 250ms; allowed: fast or base. Nearest: fast (200ms).",
      );
    });

    it("measures what is seen: the duration divided by the playback rate", () => {
      const fast = anim({ duration: 400 });
      const record = { ...fast, timing: { ...fast.timing, playbackRate: 2 } };
      expect(checkBudgets(one([record]), budgets({ durations: [200] }))!.findings).toEqual([]);
    });

    it("skips loops and durations it could not read", () => {
      const unknown = { ...anim({ duration: 999 }), provenance: { duration: "unavailable" } };
      const result = checkBudgets(
        one([anim({ duration: 999, iterations: "infinite" }), unknown as AnimationRecord]),
        budgets({ durations: [200] }),
      )!;
      expect(result.findings).toEqual([]);
    });
  });

  describe("easing", () => {
    it("matches curves, not spellings", () => {
      const result = checkBudgets(
        one([anim({ easing: "cubic-bezier(0.25, 0.1, 0.25, 1)" })]),
        budgets({ easings: { "--ease": "ease" } }),
      )!;
      expect(result.findings).toEqual([]);
    });

    it("reports a curve outside the allowed ones with the nearest token", () => {
      const result = checkBudgets(
        one([anim({ easing: "ease-in-out" })]),
        budgets({
          easings: { "--ease-out-expo": "cubic-bezier(0.16, 1, 0.3, 1)", "--linear": "linear" },
        }),
      )!;
      expect(result.findings).toHaveLength(1);
      expect(result.findings[0]).toMatchObject({
        rule: "easing",
        value: "ease-in-out",
        allowed: "--ease-out-expo or --linear",
      });
      expect(result.findings[0]!.message).toMatch(/Nearest: --linear, 0\.\d\d away\./);
    });

    it("compares adapter easings by their samples", () => {
      const record = anim({ type: "gsap", easing: "linear" });
      const gsap: AnimationRecord = {
        ...record,
        timing: {
          ...record.timing,
          effectiveEasing: {
            value: "power1.in",
            kind: "gsap",
            scope: "effect",
            samples: Array.from({ length: 33 }, (_, i) => (i / 32) ** 2),
            samplesSource: "sampled",
          },
        },
      };
      const allowed = checkBudgets(
        one([gsap]),
        budgets({ easings: ["cubic-bezier(0.33, 0, 0.67, 0.33)"], tolerance: { easing: 0.05 } }),
      )!;
      expect(allowed.findings).toEqual([]);
      const refused = checkBudgets(one([gsap]), budgets({ easings: ["linear"] }))!;
      expect(refused.findings[0]).toMatchObject({ value: "power1.in" });
    });

    it("checks each keyframe segment's easing and skips curves it cannot know", () => {
      const record = anim({ type: "css-animation" });
      const perKeyframe: AnimationRecord = {
        ...record,
        timing: {
          ...record.timing,
          keyframeEasings: ["ease-in", "linear", "ease-in"],
          effectiveEasing: { value: "per-keyframe", kind: "per-keyframe", scope: "segment" },
        },
      };
      const unknown: AnimationRecord = {
        ...record,
        id: "unknown",
        timing: {
          ...record.timing,
          effectiveEasing: { value: "myEase", kind: "custom", scope: "effect" },
        },
      };
      const result = checkBudgets(one([perKeyframe, unknown]), budgets({ easings: ["linear"] }))!;
      expect(result.findings.map((f) => f.value)).toEqual(["ease-in"]);
    });

    it("rejects easing tokens that are not CSS easings", () => {
      expect(() => budgets({ easings: ["power2.out"] })).toThrow(/CSS easing/);
    });
  });

  describe("layout-property", () => {
    it("reports layout properties that change, in kebab case", () => {
      const result = checkBudgets(
        one([
          withTrack(anim({ key: "test-id:panel" }), "height", "0px", "240px"),
          withTrack(anim({ key: "test-id:menu", name: "x" }), "marginTop", "0px", "8px"),
          withTrack(anim({ key: "test-id:card", name: "y" }), "transform", "none", "scale(2)"),
          withTrack(anim({ key: "test-id:same", name: "z" }), "width", "10px", "10px"),
        ]),
        budgets({ layoutProperties: true }),
      )!;
      expect(result.findings.map((f) => [f.element, f.value])).toEqual([
        ["test-id:menu", "margin-top"],
        ["test-id:panel", "height"],
      ]);
      expect(result.findings[1]!.allowed).toBe("transform or opacity");
    });

    it("also reports loops and scroll-linked animations", () => {
      const loop = withTrack(
        anim({ key: "test-id:bar", iterations: "infinite" }),
        "left",
        "0%",
        "100%",
      );
      const result = checkBudgets(one([loop]), budgets({ layoutProperties: true }))!;
      expect(result.findings).toHaveLength(1);
    });
  });

  describe("severity, failOn and ignore", () => {
    it("uses per-rule severities and turns rules off", () => {
      const capture = one([anim({ duration: 250 })]);
      const info = checkBudgets(
        capture,
        budgets({ durations: [200], maxDuration: 100, severity: { duration: "info" } }),
      )!;
      expect(info.findings.map((f) => [f.rule, f.severity])).toEqual([
        ["max-duration", "warning"],
        ["duration", "info"],
      ]);
      const off = checkBudgets(
        capture,
        budgets({ durations: [200], maxDuration: 100, severity: { "max-duration": "off" } }),
      )!;
      expect(off.rules).toEqual(["duration"]);
      expect(off.findings.map((f) => f.rule)).toEqual(["duration"]);
    });

    it("fails only on findings at or above failOn", () => {
      const capture = one([anim({ duration: 250 })]);
      const check = (b: BudgetsConfig) => checkBudgets(capture, budgets(b))!;
      expect(check({ durations: [200], severity: { duration: "info" } }).status).toBe("passed");
      expect(
        check({ durations: [200], severity: { duration: "info" }, failOn: "info" }).status,
      ).toBe("failed");
      expect(check({ durations: [200], failOn: "critical" }).status).toBe("passed");
      expect(check({ durations: [200], severity: { duration: "critical" } }).status).toBe("failed");
      const never = check({
        durations: [200],
        severity: { duration: "critical" },
        failOn: "never",
      });
      expect(never.status).toBe("passed");
      expect(never.counts).toEqual({ critical: 1, warning: 0, info: 0 });
    });

    it("leaves ignored scenarios and elements out", () => {
      const capture = bundle([
        scenario("intro", [checkpoint("load", [anim({ duration: 999 })])]),
        scenario("menu", [
          checkpoint("open", [
            anim({ key: "test-id:spinner", duration: 999 }),
            anim({ key: "test-id:menu", duration: 200 }),
          ]),
        ]),
      ]);
      const result = checkBudgets(
        capture,
        budgets({ durations: [200], ignore: { scenarios: ["in*"], elements: ["test-id:spin*"] } }),
      )!;
      expect(result.findings).toEqual([]);
      expect(result.checked).toEqual({ scenarios: 1, checkpoints: 1, animations: 1 });
    });
  });
});
