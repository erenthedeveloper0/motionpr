import { describe, expect, it } from "vitest";
import {
  accessibilityConfigSchema,
  accessibilityMarkdown,
  captureBundleSchema,
  mergeAccessibilityResults,
  type AccessibilityConfig,
  type AnimationRecord,
  type CaptureBundle,
  type Checkpoint,
  type ScrollMotionRecord,
} from "@motionpr/core";
import { accessibilityExitCode, auditReducedMotion, measureMotion } from "../src/index.ts";
import { anim, bundle, checkpoint, element, scenario } from "./helpers.ts";

const settings = (c: AccessibilityConfig = {}) => accessibilityConfigSchema.parse(c);
const one = (animations: AnimationRecord[], over: Partial<Checkpoint> = {}) =>
  bundle([scenario("hero", [checkpoint("open", animations, over)])]);
const audit = (
  reduced: CaptureBundle,
  full: CaptureBundle | null = null,
  c?: AccessibilityConfig,
) => auditReducedMotion({ reduced, full, config: settings(c) });

/** A record whose element scales from `from` to `to` (transform), centred, without moving. */
function zoom(from: number, to: number, key = "test-id:modal"): AnimationRecord {
  const record = anim({ key, translateX: [0, 0] });
  return {
    ...record,
    samples: record.samples.map((s) => {
      const k = from + (to - from) * s.progress;
      return { ...s, numeric: { ...s.numeric, scaleX: k, scaleY: k } };
    }),
  };
}

/** A scroller moving from 0 to `to` over `ms`, one sample per frame. */
function scroller(
  to: number,
  ms: number,
  o: { source?: "lenis" | "native"; behavior?: string; lag?: number } = {},
): ScrollMotionRecord {
  const frames = Math.max(1, Math.round(ms / 16));
  const samples = Array.from({ length: frames + 1 }, (_, i) => {
    const pos = (to * i) / frames;
    return {
      time: i * 16,
      actualScroll: pos,
      animatedScroll: pos,
      targetScroll: i === frames ? to : Math.min(to, pos + (o.lag ?? 0)),
      progress: pos / 2000,
      velocity: 0,
      direction: 1,
      isScrolling: i < frames,
      isStopped: false,
      limit: 2000,
    };
  });
  return {
    id: `${o.source ?? "native"}:window:vertical`,
    source: o.source ?? "native",
    sessionId: o.source === "lenis" ? "main" : "document",
    axis: "vertical",
    wrapper: null,
    config: o.source === "lenis" ? { lerp: 0.1 } : { scrollBehavior: o.behavior ?? "auto" },
    samples,
    events: samples.length,
    prefersReducedMotion: true,
    completeness: { status: "complete", reasons: [] },
    meta: {},
  };
}

describe("auditReducedMotion", () => {
  it("finds a large translation, how far and how fast, and that reduced motion changed nothing", () => {
    const slide = anim({ key: "test-id:drawer", translateX: [0, 200], duration: 400 });
    const result = audit(one([slide]), one([slide]));
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]).toMatchObject({
      rule: "large-translation",
      severity: "warning",
      wcag: "2.3.3",
      scenario: "hero@default",
      checkpoint: "open",
      element: "test-id:drawer",
      selector: '[data-testid="test-id:drawer"]',
      animations: [slide.id],
      distance: 200,
      // 200px in five 80ms steps.
      speed: 500,
      fullMotion: { status: "unchanged", distance: 200 },
      value: "moves 200px at up to 500px/s",
      allowed: "at most 48px",
    });
    expect(result.findings[0]!.message).toContain("prefers-reduced-motion changes nothing here");
    expect(result.findings[0]!.message).toContain("WCAG 2.3.3 Animation from Interactions");
    // Findings never fail a run unless a rule says so.
    expect(result.status).toBe("passed");
    expect(result.failOn).toBe("never");
    expect(accessibilityExitCode(result)).toBe(0);
    expect(result.checked).toEqual({
      scenarios: 1,
      checkpoints: 1,
      animations: 1,
      fullMotionAnimations: 1,
      scrollers: 0,
    });
  });

  it("says how far the element moved with full motion when reduced motion shortened it", () => {
    const result = audit(
      one([anim({ translateX: [0, 100] })]),
      one([anim({ translateX: [0, 300] })]),
    );
    expect(result.findings[0]!.fullMotion).toEqual({
      status: "changed",
      distance: 300,
      scaleChange: 0,
    });
    expect(result.findings[0]!.message).toContain("; 300px with full motion");
  });

  it("compares nothing in a checkpoint the full-motion capture does not have", () => {
    const reduced = bundle([
      scenario("hero", [
        checkpoint("page load (reduced-motion audit)", [anim()]),
        checkpoint("open", []),
      ]),
    ]);
    const [finding] = audit(reduced, one([anim()])).findings;
    expect(finding).toMatchObject({
      checkpoint: "page load (reduced-motion audit)",
      fullMotion: null,
    });
  });

  it("leaves movement within maxDistance, and a fade, alone", () => {
    const result = audit(
      one([
        anim({ key: "test-id:nudge", translateX: [0, 24] }),
        anim({ key: "test-id:fade", translateX: [0, 0], opacity: [0, 1], props: ["opacity"] }),
      ]),
    );
    expect(result.findings).toEqual([]);
    expect(result.checked.animations).toBe(2);
    expect(audit(one([anim({ translateX: [0, 24] })]), null, { maxDistance: 20 }).findings).toEqual(
      [expect.objectContaining({ rule: "large-translation", distance: 24 })],
    );
  });

  it("measures transform animations by their translation, not the box a scale moves", () => {
    const record = zoom(0.5, 1);
    // A scale around a corner moves the box centre; the translation stays at zero.
    const cornered = {
      ...record,
      samples: record.samples.map((s) => ({
        ...s,
        box: { x: 0, y: 0, width: 400 * s.numeric.scaleX!, height: 400 * s.numeric.scaleY! },
      })),
    };
    expect(measureMotion(cornered)).toMatchObject({ distance: 0, scaleChange: 0.5 });
    const box = {
      ...cornered,
      properties: [{ property: "width", keyframes: [], from: null, to: null }],
    };
    expect(measureMotion(box).distance).toBeCloseTo(141.4, 1);
  });

  it("finds zoom beyond maxScaleChange", () => {
    const result = audit(one([zoom(0.5, 1), zoom(0.9, 1, "test-id:card")]));
    expect(result.findings).toEqual([
      expect.objectContaining({
        rule: "zoom",
        element: "test-id:modal",
        scaleChange: 0.5,
        value: "scales 0.5× → 1×, 50% change",
        allowed: "at most 20%",
      }),
    ]);
  });

  it("reports scroll-linked motion as such, with its rate, and never as a translation too", () => {
    const parallax: AnimationRecord = {
      ...anim({ key: "test-id:layer", translateX: [0, 120] }),
      timeline: "scroll",
      scrollLink: {
        start: 0,
        end: 1200,
        axis: "vertical",
        scroller: null,
        scrub: 0,
        toggleActions: null,
      },
    };
    const fade: AnimationRecord = {
      ...anim({ key: "test-id:title", translateX: [0, 0], opacity: [0, 1], props: ["opacity"] }),
      timeline: "view",
    };
    const result = audit(one([parallax, fade]));
    expect(result.findings).toEqual([
      expect.objectContaining({
        rule: "scroll-linked",
        element: "test-id:layer",
        distance: 120,
        speed: null,
        scrollRate: 0.1,
        value: "moves 120px as the page scrolls (0.1px per px scrolled)",
      }),
    ]);
  });

  it("names CSS scroll timelines recorded without samples by the transform they change", () => {
    const record: AnimationRecord = {
      ...anim({ key: "test-id:band", props: ["transform"] }),
      timeline: "scroll",
      samples: [],
      completeness: { status: "metadata-only", reasons: ["scroll-driven"] },
      properties: [{ property: "transform", keyframes: [], from: "none", to: "translateY(-80px)" }],
    };
    const [finding] = audit(one([record])).findings;
    expect(finding).toMatchObject({ rule: "scroll-linked", distance: null });
    expect(finding!.value).toBe("moves as the page scrolls");
  });

  it("finds loops that play on their own (WCAG 2.2.2), not those an interaction starts", () => {
    const loop = anim({ key: "test-id:marquee", iterations: "infinite", translateX: [0, 300] });
    const onLoad = audit(
      one([loop], { window: { origin: "navigation", latency: null, end: 5000, capped: true } }),
    );
    expect(onLoad.findings).toEqual([
      expect.objectContaining({
        rule: "autoplay-loop",
        wcag: "2.2.2",
        iterations: "infinite",
        duration: null,
        value: "repeats forever, moving 300px",
      }),
    ]);
    expect(onLoad.findings[0]!.message).toContain("WCAG 2.2.2 Pause, Stop, Hide");
    // Started by the click: not automatic, and too long a slide for reduced motion instead.
    expect(audit(one([loop])).findings.map((f) => f.rule)).toEqual(["large-translation"]);
    // Already running when the step came.
    const before = { ...loop, startTime: -400 };
    expect(audit(one([before])).findings.map((f) => f.rule)).toEqual(["autoplay-loop"]);
  });

  it("counts long finite motion and blinking as loops, but not a colour that cycles", () => {
    const load = {
      window: { origin: "navigation" as const, latency: null, end: 9000, capped: false },
    };
    const long = anim({ key: "test-id:ticker", duration: 6000, translateX: [0, 30] });
    const blink = anim({
      key: "test-id:badge",
      iterations: "infinite",
      translateX: [0, 0],
      opacity: [1, 0],
      props: ["opacity"],
    });
    const colour = {
      ...anim({ key: "test-id:glow", iterations: "infinite", translateX: [0, 0] }),
      properties: [
        { property: "background-color", keyframes: [], from: "rgb(0, 0, 0)", to: "rgb(9, 9, 9)" },
      ],
    };
    const result = audit(one([long, blink, colour], load));
    expect(result.findings.map((f) => [f.element, f.rule, f.value])).toEqual([
      ["test-id:badge", "autoplay-loop", "repeats forever"],
      ["test-id:ticker", "autoplay-loop", "plays for 6000ms, moving 30px"],
    ]);
    expect(audit(one([long], load), null, { maxLoopDuration: 8000 }).findings).toEqual([]);
  });

  it("finds smooth scrolling the page asks for, and leaves instant jumps alone", () => {
    const smooth = audit(one([], { scrollMotion: [scroller(800, 400, { behavior: "smooth" })] }));
    expect(smooth.findings).toEqual([
      expect.objectContaining({
        rule: "smooth-scroll",
        element: "window",
        scroll: "native:window:vertical",
        distance: 800,
        duration: 400,
        speed: 2000,
        animations: [],
      }),
    ]);
    expect(smooth.findings[0]!.message).toMatch(/^The page still scrolls smoothly/);
    expect(smooth.checked.scrollers).toBe(1);
    // `scroll-behavior: auto`: how the browser scrolls a wheel is not the page's doing.
    expect(audit(one([], { scrollMotion: [scroller(800, 400)] })).findings).toEqual([]);
    // A jump in one frame.
    expect(
      audit(one([], { scrollMotion: [scroller(800, 16, { behavior: "smooth" })] })).findings,
    ).toEqual([]);
  });

  it("finds Lenis still smoothing, from the position trailing its target", () => {
    const lenis = scroller(600, 500, { source: "lenis", lag: 40 });
    expect(audit(one([], { scrollMotion: [lenis] })).findings).toEqual([
      expect.objectContaining({ rule: "smooth-scroll", scroll: "lenis:window:vertical" }),
    ]);
    const immediate = scroller(600, 16, { source: "lenis" });
    expect(audit(one([], { scrollMotion: [immediate] })).findings).toEqual([]);
  });

  it("groups the animations that move one element into one finding", () => {
    const x = anim({ key: "test-id:card", name: "x", translateX: [0, 100] });
    const y = anim({ key: "test-id:card", name: "y", translateX: [0, 60] });
    const [finding, ...rest] = audit(one([x, y])).findings;
    expect(rest).toEqual([]);
    expect(finding).toMatchObject({ animations: [x.id, y.id], distance: 100 });
  });

  it("applies ignore, severity and failOn", () => {
    const capture = bundle([
      scenario("hero", [checkpoint("open", [anim({ key: "test-id:spinner" }), anim()])]),
      scenario("intro", [checkpoint("load", [anim()])]),
    ]);
    const ignored = audit(capture, null, {
      ignore: { scenarios: ["intr?"], elements: ["test-id:spin*"] },
    });
    expect(ignored.findings.map((f) => `${f.scenario} ${f.element}`)).toEqual([
      "hero@default test-id:panel",
    ]);
    expect(ignored.checked).toMatchObject({ scenarios: 1, animations: 1 });
    const strict = audit(capture, null, {
      severity: { "large-translation": "critical" },
      failOn: "critical",
    });
    expect(strict.status).toBe("failed");
    expect(strict.counts).toEqual({ critical: 3, warning: 0, info: 0 });
    expect(accessibilityExitCode(strict)).toBe(1);
    const off = audit(capture, null, { severity: { "large-translation": "off" } });
    expect(off.rules).not.toContain("large-translation");
    expect(off.findings).toEqual([]);
  });

  it("skips elements adapters animate off screen and lists scenarios whose capture failed", () => {
    const value = anim({ key: "adapter:motion:value:x" });
    value.element = { ...element("adapter:motion:value:x"), method: "adapter" };
    const capture = bundle([
      scenario("hero", [checkpoint("open", [value])]),
      scenario("menu", [], { status: "failed" }),
    ]);
    const result = audit(capture);
    expect(result.findings).toEqual([]);
    expect(result.checked.animations).toBe(0);
    expect(result.failedScenarios).toEqual(["menu@default"]);
  });

  it("is stored in capture.json and read back; shards add up", () => {
    const a = audit(one([anim()]), one([anim()]));
    const b = audit(
      bundle([scenario("menu", [checkpoint("open", [anim(), anim({ key: "test-id:b" })])])]),
    );
    const parsed = captureBundleSchema.parse({ ...one([anim()]), accessibility: a });
    expect(parsed.accessibility).toEqual(a);
    const merged = mergeAccessibilityResults([a, undefined, b])!;
    expect(merged.findings).toHaveLength(3);
    expect(merged.checked).toEqual({
      scenarios: 2,
      checkpoints: 2,
      animations: 3,
      fullMotionAnimations: null,
      scrollers: 0,
    });
    expect(mergeAccessibilityResults([undefined])).toBeUndefined();
  });

  it("writes a Markdown section for the step summary", () => {
    const md = accessibilityMarkdown(
      audit(one([anim({ key: "test-id:drawer" })]), one([anim({ key: "test-id:drawer" })])),
    );
    expect(md).toContain("### Reduced motion · 1 finding");
    expect(md).toContain("captured again with `prefers-reduced-motion: reduce`");
    expect(md).toContain(
      "| 🟠 | `large-translation` | 2.3.3 | `hero@default` › open · `test-id:drawer` | moves 200px at up to 500px/s (same with full motion) | at most 48px |",
    );
    expect(accessibilityMarkdown(audit(one([])))).toContain("nothing left to take away");
  });
});

describe("accessibility config", () => {
  it("is off by default and never fails a run unless told to", () => {
    expect(settings()).toEqual({
      enabled: false,
      maxDistance: 48,
      maxScaleChange: 0.2,
      maxLoopDuration: 5000,
      ignore: { scenarios: [], elements: [] },
      severity: {},
      failOn: "never",
    });
    expect(() => settings({ maxScaleChange: 1.5 })).toThrow();
    expect(() => settings({ severity: { parallax: "warning" } as never })).toThrow();
  });
});
