import { describe, expect, it } from "vitest";
import {
  resolveConfig,
  type ScrollLink,
  type ScrollMotionRecord,
  type TimelineRecord,
} from "@motionpr/core";
import {
  compareScrollRecords,
  compareTimelineRecords,
  measureScroll,
  scrollMetrics,
  unevenDelivery,
} from "../src/index.ts";

const config = resolveConfig({ baseURL: "http://x", scenarios: [{ id: "x" }] }).comparison;

/**
 * Lenis-like lerp scroll from `from` to `to`, one sample per frame starting at `t0`. The first new
 * position comes `restGap` ms (default: a frame) after the rest sample (the agent re-stamps that
 * one to the window origin), and the scroll snaps to `to` once it is within `snapPx` (Lenis
 * 1.3.27: about half a pixel; 1.3.28+: 0.05 px). With `missedFrames`, the page missed that many
 * frames as the scroll began: the first step covers them too, and the samples go on a frame apart.
 */
function lerpScroll(
  to: number,
  {
    from = 0,
    lerp = 0.1,
    frame = 16.667,
    t0 = 0,
    restGap = null as number | null,
    snapPx = 0.5,
    missedFrames = 0,
    overshoot = 0,
    source = "lenis" as "lenis" | "native",
  } = {},
): ScrollMotionRecord {
  const samples: ScrollMotionRecord["samples"] = [];
  let pos = from;
  let t = t0 - frame + (restGap ?? frame);
  const goal = to + overshoot;
  samples.push(sample(t0, pos, to));
  for (let i = 0; i < 400; i++) {
    t += frame;
    const target = i < 30 ? goal : to;
    for (let k = 0; k <= (i === 0 ? missedFrames : 0); k++) pos += (target - pos) * lerp;
    if (Math.abs(to - pos) < snapPx && i >= 30) pos = to;
    samples.push(sample(t, Math.round(pos * 1000) / 1000, to));
    if (pos === to) break;
  }
  samples.push(sample(t + 200, to, to));
  return {
    id: `${source}:window:vertical`,
    source,
    sessionId: "main",
    axis: "vertical",
    wrapper: null,
    config: { lerp },
    samples,
    events: samples.length,
    prefersReducedMotion: false,
    completeness: { status: "complete", reasons: [] },
    meta: {},
  };
}

function sample(time: number, pos: number, target: number) {
  return {
    time,
    actualScroll: Math.round(pos),
    animatedScroll: pos,
    targetScroll: target,
    progress: pos / 3000,
    velocity: 0,
    direction: 1,
    isScrolling: "smooth" as const,
    isStopped: false,
    limit: 3000,
  };
}

describe("scrollMetrics", () => {
  it("derives distance, duration, peak velocity and the normalized curve", () => {
    const m = scrollMetrics(lerpScroll(1200), config);
    expect(m).toMatchObject({
      start: 0,
      end: 1200,
      target: 1200,
      distance: 1200,
      unsettled: false,
    });
    expect(m.duration!).toBeGreaterThan(500);
    expect(m.peakVelocity).toBeGreaterThan(5);
    expect(m.peakVelocityAt!).toBeLessThan(0.1); // lerp scrolls are fastest at the start
    expect(m.curve).toHaveLength(33);
    expect(m.curve![0]).toBe(0);
    expect(m.curve!.at(-1)).toBe(1);
    expect(m.overshoot).toBe(0);
  });

  it("measures overshoot and direction changes", () => {
    const m = scrollMetrics(lerpScroll(1200, { overshoot: 200 }), config);
    expect(m.overshoot).toBeGreaterThan(20);
    expect(m.directionChanges).toBe(1);
  });

  it("reports no movement for a still scroller", () => {
    const r = lerpScroll(0);
    const m = scrollMetrics(r, config);
    expect(m.duration).toBeNull();
    expect(m.curve).toBeNull();
  });

  it("flags a scroller still moving at the end of the window as unsettled", () => {
    const r = lerpScroll(1200);
    r.samples = r.samples.slice(0, 20);
    expect(scrollMetrics(r, config).unsettled).toBe(true);
  });
});

/**
 * A Lenis scroll as Lenis computes it with `lerp`: frame-rate independent damping over the time
 * between its `raf()` calls. `frames` are the times (ms) of those calls on Lenis's clock and the
 * window times the page saw each new position at; the first covers one 60 Hz frame (Lenis's
 * `startRaf()`), later frames continue at `frame` ms until the scroll settles. With `engine`, the
 * samples carry Lenis's clock, as the adapter records it since 0.8.0-alpha.
 */
function lenisRun(
  to: number,
  frames: { engine: number; seen: number }[],
  { lerp = 0.1, frame = 16.667, engine = true } = {},
): ScrollMotionRecord {
  const timed = [...frames];
  let pos = 0;
  let last = timed[0]!.engine - 1000 / 60;
  const samples: ScrollMotionRecord["samples"] = [
    { ...sample(0, 0, to), ...(engine ? { engineTime: last - 100 } : {}) },
  ];
  for (let i = 0; i < 400; i++) {
    const f = timed[i] ?? {
      engine: timed[i - 1]!.engine + frame,
      seen: timed[i - 1]!.seen + frame,
    };
    timed[i] = f;
    pos += (to - pos) * (1 - Math.exp((-lerp * 60 * (f.engine - last)) / 1000));
    last = f.engine;
    if (Math.abs(to - pos) < 0.5) pos = to;
    samples.push({
      ...sample(f.seen, Math.round(pos * 1000) / 1000, to),
      ...(engine ? { engineTime: f.engine } : {}),
    });
    if (pos === to) break;
  }
  const end = samples.at(-1)!;
  samples.push({ ...end, time: end.time + 200 });
  return { ...lerpScroll(to), samples, events: samples.length };
}

describe("compareScrollRecords", () => {
  it("times a Lenis movement on Lenis's clock when the page saw its frames back to back", () => {
    // examples/astro-lenis under load, Chromium (0.8.0-alpha release check): after the click the
    // page ran Lenis's queued frames back to back, three steps of a frame each within 1.8 ms. In
    // one capture the next position came 17.4 ms later but two frames on (one raf() covering
    // 33 ms), in the other a frame on: the same build compared as "Peak scroll velocity 10.78 →
    // 5.37 px/ms (-50%)", a warning, and a capture whose frames ran on time read a 12% easing
    // change at 4% of the movement. The positions are a function of Lenis's own frame times.
    const onTime = lenisRun(1260, [{ engine: 0, seen: 16.67 }]);
    const queuedThenSkip = lenisRun(1260, [
      { engine: 0, seen: 16.67 },
      { engine: 16.667, seen: 17.27 },
      { engine: 50, seen: 34.67 },
    ]);
    const queuedThree = lenisRun(1260, [
      { engine: 0, seen: 16.67 },
      { engine: 16.667, seen: 17.27 },
      { engine: 33.333, seen: 18.47 },
      { engine: 50, seen: 35.07 },
    ]);
    // Four steps that reached the page 33 ms late, within 1.8 ms of each other.
    const lateFour = lenisRun(1260, [
      { engine: 0, seen: 50 },
      { engine: 16.667, seen: 50.6 },
      { engine: 33.333, seen: 51.2 },
      { engine: 50, seen: 51.8 },
      { engine: 66.667, seen: 68.4 },
    ]);
    const peak = (r: ScrollMotionRecord) => scrollMetrics(r, config).peakVelocity;
    for (const [b, c] of [
      [queuedThenSkip, queuedThree],
      [onTime, queuedThree],
      [onTime, queuedThenSkip],
      [onTime, lateFour],
    ] as const) {
      const [cmp] = compareScrollRecords([b], [c], config);
      expect(cmp!.changes).toEqual([]);
      expect(cmp!.curve!.maxDeviation).toBeLessThan(0.01);
      expect(Math.abs(peak(b) - peak(c)) / peak(c)).toBeLessThan(0.05);
    }

    // Without Lenis's clock (a capture before 0.8.0-alpha) the window's is all there is.
    const strip = (r: ScrollMotionRecord): ScrollMotionRecord => ({
      ...r,
      samples: r.samples.map(({ engineTime: _engine, ...rest }) => rest),
    });
    expect(peak(strip(queuedThenSkip)) / peak(strip(queuedThree))).toBeGreaterThan(1.8);
    const kinds = (b: ScrollMotionRecord, c: ScrollMotionRecord) =>
      compareScrollRecords([strip(b)], [strip(c)], config)[0]!.changes.map((x) => [
        x.kind,
        x.severity,
      ]);
    expect(kinds(queuedThenSkip, queuedThree)).toEqual([["scroll-velocity", "warning"]]);
    expect(kinds(onTime, queuedThree)).toContainEqual(["scroll-curve", "warning"]);
    // The duration still counts on the window's clock, from the interaction: a scroll whose frames
    // all came 400 ms later takes longer to settle, with the same easing.
    const later = lenisRun(1260, [{ engine: 0, seen: 416.67 }]);
    const [delayed] = compareScrollRecords([onTime], [later], config);
    expect(delayed!.changes.map((x) => [x.kind, x.severity])).toEqual([
      ["scroll-duration", "warning"],
    ]);
  });

  it("gives the audit the peak speed the comparison has", () => {
    // Chromium, a Lenis wheel scroll: two samples 0.03 ms apart with a frame's movement between
    // them read as 237 px/ms in the report, and 1 ms apart in WebKit as 78 px/ms.
    const queued = lenisRun(1260, [
      { engine: 0, seen: 16.67 },
      { engine: 16.667, seen: 17.7 },
      { engine: 33.333, seen: 35.07 },
    ]);
    const old = {
      ...queued,
      samples: queued.samples.map(({ engineTime: _e, ...rest }) => rest),
    };
    for (const r of [queued, old, lenisRun(800, [{ engine: 0, seen: 300 }])]) {
      const { peakVelocity } = scrollMetrics(r, config);
      expect(peakVelocity).toBeGreaterThan(3);
      expect(Math.abs(measureScroll(r)!.speed - peakVelocity * 1000)).toBeLessThanOrEqual(1);
    }
    // A jump has a distance, and no speed.
    const jump = { ...queued, samples: [sample(0, 0, 800), sample(16.7, 800, 800)] };
    expect(measureScroll(jump)).toMatchObject({ distance: 800, speed: 0 });
    expect(scrollMetrics(jump, config).peakVelocity).toBe(0);
  });

  it("times a Lenis movement on the window's clock when the engine's does not move with the positions", () => {
    // Lenis following a native scroll (or jumping with `immediate`) emits outside its raf(), and
    // its time stays where the last frame left it.
    const r = lenisRun(1200, [{ engine: 0, seen: 16.67 }]);
    const stale = {
      ...r,
      samples: r.samples.map((x, i) => (i > 5 ? { ...x, engineTime: 999 } : x)),
    };
    const none = { ...r, samples: r.samples.map(({ engineTime: _e, ...rest }) => rest) };
    expect(scrollMetrics(stale, config)).toEqual(scrollMetrics(none, config));
    expect(scrollMetrics(stale, config).peakVelocity).toBeGreaterThan(5);
  });

  it("ignores browser scheduling noise: time offsets and frame jitter", () => {
    const b = lerpScroll(1200);
    const c = lerpScroll(1200, { t0: 23, frame: 16.9 });
    const [cmp] = compareScrollRecords([b], [c], config);
    expect(cmp!.status).toBe("unchanged");
    expect(cmp!.changes).toEqual([]);
  });

  it("starts the curve a frame before the first new position, wherever the window origin fell before it", () => {
    // Headless WebKit draws 30 frames a second; Lenis's damping then moves 18% per frame. The rest
    // sample is re-stamped to the window origin, which the interaction or another animation can
    // place anywhere before the first new position: the curve must not begin there.
    const at30fps = { frame: 33.333, lerp: 0.181 };
    const early = lerpScroll(1200, { ...at30fps, restGap: 1 });
    const late = lerpScroll(1200, { ...at30fps, restGap: 32 });
    const [cmp] = compareScrollRecords([early], [late], config);
    expect(cmp!.curve!.maxDeviation).toBeLessThan(config.scroll.curveTolerance);
    expect(cmp!.changes).toEqual([]);
    // The duration still counts from the interaction.
    expect(cmp!.candidate!.duration! - cmp!.baseline!.duration!).toBeCloseTo(31, 0);
  });

  it("compares easing from the first progress both captures observed when frames were missed as a scroll began", () => {
    // CI on main (dc54a20), headless WebKit at 30 fps: the page missed a frame as a Lenis scroll
    // began, so its first step covered two frames (33% of the distance instead of 18%), and two
    // captures of one build compared as "Scroll easing changed: progress deviates up to 13% of
    // the distance at 3% of the movement", a warning.
    const at30fps = { frame: 33.333, lerp: 0.181 };
    const onTime = lerpScroll(4800, at30fps);
    const [one] = compareScrollRecords(
      [onTime],
      [lerpScroll(4800, { ...at30fps, missedFrames: 1 })],
      config,
    );
    expect(one!.curve!.maxDeviation).toBeLessThan(0.01);
    expect(one!.changes).toEqual([]);
    // However many: the curve before the first observed position is not compared.
    for (const missedFrames of [2, 4]) {
      const [cmp] = compareScrollRecords(
        [onTime],
        [lerpScroll(4800, { ...at30fps, missedFrames })],
        config,
      );
      expect(cmp!.curve!.maxDeviation).toBeLessThan(0.01);
      expect(cmp!.changes.filter((c) => c.rule === "scroll-curve")).toEqual([]);
    }
  });

  it("still finds a different easing when the scrolls' first steps differ", () => {
    // Ease-out cubic against a linear scroll of the same distance and duration: the first steps
    // differ (7% against 2.5%), and so does everything after them.
    const frames = 40;
    const scroll = (at: (x: number) => number): ScrollMotionRecord => ({
      ...lerpScroll(1200),
      samples: [
        ...Array.from({ length: frames + 1 }, (_, i) =>
          sample(i * 16.667, Math.round(1200 * at(i / frames)), 1200),
        ),
        sample(frames * 16.667 + 300, 1200, 1200),
      ],
    });
    const [cmp] = compareScrollRecords(
      [scroll((x) => 1 - (1 - x) ** 3)],
      [scroll((x) => x)],
      config,
    );
    expect(cmp!.changes.find((c) => c.rule === "scroll-curve")).toMatchObject({
      severity: "warning",
    });
    expect(cmp!.curve!.maxDeviation).toBeGreaterThan(0.3);
  });

  it("still reports a scroll that begins later as taking longer to settle, not as new easing", () => {
    const [cmp] = compareScrollRecords(
      [lerpScroll(1200)],
      [lerpScroll(1200, { restGap: 400 })],
      config,
    );
    expect(cmp!.changes.map((c) => [c.kind, c.severity])).toEqual([["scroll-duration", "warning"]]);
  });

  it("settles where the scroller stays within half a pixel of its final position, not at its last sub-pixel step", () => {
    // Lenis 1.3.28 snaps to the target within 0.05 px instead of half a pixel: the same scroll
    // moved on for 22 frames by fractions of a pixel and read as "Scroll takes 1299ms → 1683ms
    // to settle" and "Scroll easing changed" (a warning each) after a patch update.
    const half = lerpScroll(1200);
    const fine = lerpScroll(1200, { snapPx: 0.05 });
    expect(fine.samples.length).toBeGreaterThan(half.samples.length + 20);
    expect(scrollMetrics(fine, config).duration).toBe(scrollMetrics(half, config).duration);
    const [cmp] = compareScrollRecords([half], [fine], config);
    expect(cmp!.changes).toEqual([]);
  });

  it("detects a slower lerp as a longer scroll with a different curve and velocity", () => {
    const [cmp] = compareScrollRecords(
      [lerpScroll(1200)],
      [lerpScroll(1200, { lerp: 0.05 })],
      config,
    );
    const kinds = cmp!.changes.map((c) => c.kind);
    expect(kinds).toContain("scroll-duration");
    expect(kinds).toContain("scroll-velocity");
    expect(kinds).toContain("scroll-config");
    expect(cmp!.severity).toBe("warning");
  });

  it("detects a new overshoot", () => {
    const [cmp] = compareScrollRecords(
      [lerpScroll(1200)],
      [lerpScroll(1200, { overshoot: 200 })],
      config,
    );
    expect(cmp!.changes.find((c) => c.kind === "scroll-overshoot")).toMatchObject({
      severity: "warning",
    });
  });

  it("detects a different destination once (target explains the end)", () => {
    const [cmp] = compareScrollRecords([lerpScroll(1200)], [lerpScroll(1500)], config);
    const positions = cmp!.changes.filter((c) => c.rule === "scroll-position");
    expect(positions.map((c) => c.kind)).toEqual(["scroll-target"]);
  });

  it("pairs a Lenis record with a native one on the same scroller and reports the engine change", () => {
    const [cmp] = compareScrollRecords(
      [lerpScroll(1200)],
      [lerpScroll(1200, { source: "native" })],
      config,
    );
    expect(cmp!.status).toBe("changed");
    expect(cmp!.changes[0]).toMatchObject({
      kind: "scroll-config",
      before: "lenis",
      after: "native",
    });
  });

  it("reports added and removed scrollers", () => {
    const out = compareScrollRecords([lerpScroll(1200)], [], config);
    expect(out[0]!.status).toBe("removed");
    const added = compareScrollRecords([], [lerpScroll(1200)], config);
    expect(added[0]!.status).toBe("added");
  });

  it("respects severity overrides", () => {
    const off = {
      ...config,
      severity: {
        "scroll-duration": "off" as const,
        "scroll-velocity": "off" as const,
        "scroll-curve": "off" as const,
      },
    };
    const [cmp] = compareScrollRecords([lerpScroll(1200)], [lerpScroll(1200, { lerp: 0.05 })], off);
    expect(
      cmp!.changes.filter((c) =>
        ["scroll-duration", "scroll-velocity", "scroll-curve"].includes(c.rule),
      ),
    ).toEqual([]);
  });
});

describe("compareTimelineRecords", () => {
  const tl = (over: Partial<TimelineRecord> = {}): TimelineRecord => ({
    id: "gsap:hero",
    source: "gsap",
    name: "hero",
    startTime: 0,
    duration: 1000,
    iterations: 1,
    direction: "normal",
    playbackRate: 1,
    playState: "finished",
    progress: 1,
    labels: [
      { name: "intro", time: 0 },
      { name: "cards", time: 400 },
    ],
    children: ["a", "b"],
    provenance: {},
    notes: [],
    meta: {},
    ...over,
  });

  it("finds no change for identical timelines", () => {
    expect(compareTimelineRecords([tl()], [tl()], config)[0]!.changes).toEqual([]);
  });

  it("reports duration, label moves, reordering, and added/removed labels", () => {
    const [cmp] = compareTimelineRecords(
      [tl()],
      [
        tl({
          duration: 1400,
          labels: [
            { name: "cards", time: 0 },
            { name: "intro", time: 500 },
            { name: "outro", time: 900 },
          ],
        }),
      ],
      config,
    );
    const messages = cmp!.changes.map((c) => c.message);
    expect(messages.some((m) => /duration 1000ms → 1400ms/.test(m))).toBe(true);
    expect(messages.some((m) => /“intro” moved 0ms → 500ms/.test(m))).toBe(true);
    expect(messages.some((m) => /reordered: intro → cards became cards → intro/.test(m))).toBe(
      true,
    );
    expect(messages.some((m) => /“outro” added/.test(m))).toBe(true);
  });
});

describe("scroll-linked progress", () => {
  it("compares ScrollTrigger-style progress at the same scroll position", async () => {
    const { scrollLinkedChange } = await import("../src/scroll-linked.ts");
    const { anim } = await import("./helpers.ts");
    const scroll = lerpScroll(1200);
    // Progress = scroll / 1200 in the baseline; the candidate starts later (trigger moved).
    const trace = (offset: number) =>
      scroll.samples.map((s) => ({
        time: s.time,
        progress: Math.min(1, Math.max(0, (s.animatedScroll - offset) / (1200 - offset))),
      }));
    const b = { ...anim({ type: "gsap" }), progressTrace: trace(0), timeline: "scroll" as const };
    const same = { ...b, progressTrace: trace(0) };
    const moved = { ...b, progressTrace: trace(400) };
    expect(scrollLinkedChange(b, same, [scroll], [scroll], config)).toBeNull();
    const change = scrollLinkedChange(b, moved, [scroll], [scroll], config);
    expect(change).toMatchObject({ kind: "scroll-progress", severity: "warning" });
    expect(change!.delta!).toBeGreaterThan(0.3);
  });
});

describe("scroll-linked positions", () => {
  const link = (over: Partial<ScrollLink> = {}): ScrollLink => ({
    start: 400,
    end: 1300,
    axis: "vertical",
    scroller: null,
    scrub: 0,
    toggleActions: null,
    ...over,
  });
  const linked = async (l: ScrollLink | undefined) => {
    const { anim } = await import("./helpers.ts");
    return {
      ...anim({ type: "gsap" }),
      startTime: null,
      timeline: "scroll" as const,
      ...(l ? { scrollLink: l } : {}),
    };
  };
  const changes = async (b: ScrollLink | undefined, c: ScrollLink | undefined) => {
    const { scrollLinkChanges } = await import("../src/scroll-linked.ts");
    return scrollLinkChanges(await linked(b), await linked(c), config);
  };

  it("finds nothing when the resolved positions and settings are equal", async () => {
    expect(await changes(link(), link())).toEqual([]);
    // Within positionTolerancePx (2px): subpixel layout differences are not changes.
    expect(await changes(link(), link({ start: 401.5, end: 1298.5 }))).toEqual([]);
  });

  it("reports a moved start or end with the scroll-position rule", async () => {
    const found = await changes(link(), link({ start: 550, end: 1310 }));
    expect(found).toEqual([
      {
        kind: "scroll-start",
        rule: "scroll-position",
        before: 400,
        after: 550,
        delta: 150,
        unit: "px",
        measurement: "measured",
        severity: "warning",
        message: "Starts at scroll position 400px → 550px (+150px)",
      },
      expect.objectContaining({
        kind: "scroll-end",
        // Below warnPositionPx (24px): informational.
        severity: "info",
        delta: 10,
        message: "Ends at scroll position 1300px → 1310px (+10px)",
      }),
    ]);
    expect((await changes(link(), link({ start: 300 })))![0]!.message).toBe(
      "Starts at scroll position 400px → 300px (-100px)",
    );
  });

  it("reports scrub and toggleActions changes as scroll settings", async () => {
    expect(await changes(link(), link({ scrub: 500 }))).toEqual([
      expect.objectContaining({
        kind: "scroll-config",
        rule: "scroll-curve",
        property: "scrub",
        before: 0,
        after: 500,
        delta: 500,
        severity: "info",
        message: "Scroll setting scrub: on → 500ms",
      }),
    ]);
    // Scrubbed → played once triggered changes what drives the animation.
    const triggered = link({ scrub: null, toggleActions: "play none none none" });
    expect(await changes(link(), triggered)).toEqual([
      expect.objectContaining({
        property: "scrub",
        severity: "warning",
        message: "Scroll setting scrub: on → off (plays once triggered)",
      }),
    ]);
    expect(
      await changes(triggered, { ...triggered, toggleActions: "play none none reverse" }),
    ).toEqual([
      expect.objectContaining({
        property: "toggleActions",
        severity: "info",
        message: "Scroll setting toggleActions: play none none none → play none none reverse",
      }),
    ]);
  });

  it("does not compare positions on different scrollers or axes", async () => {
    const found = await changes(link(), link({ scroller: "test-id:panel", start: 100 }));
    expect(found).toEqual([
      expect.objectContaining({
        kind: "scroll-config",
        property: "scroller",
        severity: "warning",
        message: "Scroll-linked to document → test-id:panel",
      }),
    ]);
    expect((await changes(link(), link({ axis: "horizontal" })))![0]!.message).toBe(
      "Scroll-linked to document → document (horizontal)",
    );
  });

  it("returns null when either capture has no resolved positions", async () => {
    expect(await changes(link(), undefined)).toBeNull();
    expect(await changes(undefined, link())).toBeNull();
  });

  describe("in a comparison", () => {
    // Progress traces that disagree at the same scroll position, as live recordings under native
    // smooth scrolling can between two runs of one build.
    const scroll = lerpScroll(1200);
    const trace = (offset: number) =>
      scroll.samples.map((s) => ({
        time: s.time,
        progress: Math.min(1, Math.max(0, (s.animatedScroll - offset) / (1200 - offset))),
      }));
    const run = async (b: ScrollLink | undefined, c: ScrollLink | undefined) => {
      const { bundle, checkpoint, scenario } = await import("./helpers.ts");
      const { compareCaptures } = await import("../src/index.ts");
      const side = async (l: ScrollLink | undefined, offset: number) =>
        bundle([
          scenario("s", [
            checkpoint("scrolled", [{ ...(await linked(l)), progressTrace: trace(offset) }], {
              scrollMotion: [scroll],
            }),
          ]),
        ]);
      const result = await compareCaptures({
        baseline: { bundle: await side(b, 0), dir: "." },
        candidate: { bundle: await side(c, 400), dir: "." },
        config: { ...config, visual: { ...config.visual, enabled: false } },
      });
      return result.differences.filter((d) => d.source === "gsap").map((d) => d.detail);
    };

    it("relies on resolved positions instead of live progress when both captures have them", async () => {
      expect(await run(link(), link())).toEqual([]);
      expect(await run(link(), link({ start: 550 }))).toEqual([
        "Starts at scroll position 400px → 550px (+150px)",
      ]);
    });

    it("falls back to progress at the same scroll position for captures without them", async () => {
      const found = await run(undefined, link());
      expect(found).toHaveLength(1);
      expect(found[0]).toMatch(/^Scroll-linked progress at the same scroll position differs/);
    });
  });
});

describe("scroll-linked values", () => {
  /**
   * A ScrollTrigger-style record sampled at scroll progress `lo`..`hi` (as the agent does: only
   * where the scroll went), writing translateY = `distance` × progress and a color.
   */
  async function scrollSampled(
    distance: number,
    [lo, hi]: [number, number],
    color = (p: number) => `rgb(${Math.round(255 * p)}, 0, 0)`,
  ) {
    const { anim } = await import("./helpers.ts");
    const base = anim({ type: "gsap", props: ["transform", "background-color"], samples: 11 });
    return {
      ...base,
      startTime: null,
      timeline: "scroll" as const,
      samples: base.samples.map((s, i) => {
        const p = lo + ((hi - lo) * i) / 10;
        return {
          ...s,
          scrollProgress: p,
          values: { "background-color": color(p) },
          numeric: { ...s.numeric, translateX: 0, translateY: distance * p },
        };
      }),
    };
  }
  const compare = async (
    b: Awaited<ReturnType<typeof scrollSampled>>,
    c: Awaited<ReturnType<typeof scrollSampled>>,
  ) => {
    const { compareMatchedAnimation } = await import("../src/diff-animation.ts");
    return compareMatchedAnimation(
      { baseline: b, candidate: c, method: "exact", confidence: "high", notes: [] },
      config,
    ).changes;
  };

  it("compares at equal progress, not by sample index, when the scrolls covered different ranges", async () => {
    // Same animation; the candidate's scroll began further in. By index, every sample differs.
    const changes = await compare(
      await scrollSampled(-120, [0, 1]),
      await scrollSampled(-120, [0.3, 1]),
    );
    expect(changes).toEqual([]);
  });

  it("reports a changed distance with the progress where it differs most", async () => {
    const changes = await compare(
      await scrollSampled(-120, [0, 0.8]),
      await scrollSampled(-240, [0.2, 1]),
    );
    expect(changes.map((c) => c.message)).toEqual([
      "Scroll-linked translateY differs by up to 96px at the same scroll progress (at 80%: -96px → -192px)",
    ]);
    expect(changes[0]).toMatchObject({
      kind: "trajectory",
      severity: "warning",
      before: -96,
      after: -192,
      delta: -96,
      measurement: "measured",
    });
  });

  it("reports other properties (colors) at equal progress", async () => {
    const changes = await compare(
      await scrollSampled(-120, [0, 1]),
      await scrollSampled(-120, [0, 1], (p) => `rgb(0, 0, ${Math.round(255 * p)})`),
    );
    expect(changes).toHaveLength(1);
    expect(changes[0]).toMatchObject({ kind: "keyframes", property: "background-color (scroll)" });
    expect(changes[0]!.message).toBe(
      "Scroll-linked background-color differs at the same scroll progress (at 100%: rgba(255, 0, 0, 1) → rgba(0, 0, 255, 1))",
    );
  });

  it("is uncertain when the two scrolls reached no common progress", async () => {
    const changes = await compare(
      await scrollSampled(-120, [0, 0.4]),
      await scrollSampled(-240, [0.6, 1]),
    );
    expect(changes).toHaveLength(1);
    expect(changes[0]).toMatchObject({ kind: "completeness", severity: "uncertain" });
    expect(changes[0]!.message).toMatch(
      /reached 0%–40% scroll progress in the baseline and 60%–100%/,
    );
  });

  it("does not compare values against a baseline captured before they were sampled", async () => {
    const { anim } = await import("./helpers.ts");
    const old = {
      ...anim({ type: "gsap", props: ["transform", "background-color"] }),
      startTime: null,
      timeline: "scroll" as const,
      samples: [],
      completeness: { status: "metadata-only" as const, reasons: ["metadata only"] },
    };
    const changes = await compare(old as never, await scrollSampled(-240, [0, 1]));
    expect(changes.map((c) => [c.kind, c.severity])).toEqual([["completeness", "uncertain"]]);
  });
});

describe("native scroll containers in a comparison", () => {
  /** A native scroll container (an overflow element) that scrolled 640px. */
  async function container(): Promise<ScrollMotionRecord> {
    const { element } = await import("./helpers.ts");
    return {
      ...lerpScroll(640, { source: "native" }),
      id: "native:test-id:feed:vertical",
      sessionId: "container",
      wrapper: element("test-id:feed"),
      config: { scrollBehavior: "auto", scrollSnapType: "none" },
    };
  }
  /** Differences between a baseline and a candidate checkpoint with these scroll records. */
  async function differences(
    b: ScrollMotionRecord[],
    c: ScrollMotionRecord[],
    recorded: { baseline: boolean; candidate: boolean },
    severity: Record<string, string> = {},
  ) {
    const { bundle, checkpoint, scenario } = await import("./helpers.ts");
    const { compareCaptures } = await import("../src/index.ts");
    const side = (records: ScrollMotionRecord[], scrollContainers: boolean) => {
      const made = bundle([scenario("s", [checkpoint("scrolled", [], { scrollMotion: records })])]);
      return { ...made, settings: { ...made.settings, scrollContainers } };
    };
    const result = await compareCaptures({
      baseline: { bundle: side(b, recorded.baseline), dir: "." },
      candidate: { bundle: side(c, recorded.candidate), dir: "." },
      config: { ...config, visual: { ...config.visual, enabled: false }, severity } as never,
    });
    return result.differences.filter((d) => d.category === "scroll");
  }

  it("reports a container scroll missing from a capture that recorded containers", async () => {
    const both = { baseline: true, candidate: true };
    expect((await differences([], [await container()], both))[0]).toMatchObject({
      severity: "warning",
      title: "New native scroll motion (native:test-id:feed:vertical)",
      detail: "The candidate recorded this scroller moving 640px; the baseline did not.",
    });
    expect((await differences([await container()], [], both))[0]!.severity).toBe("critical");
  });

  it("is uncertain about a container the other capture could not record", async () => {
    const added = await differences([], [await container()], { baseline: false, candidate: true });
    expect(added).toHaveLength(1);
    expect(added[0]!.severity).toBe("uncertain");
    expect(added[0]!.detail).toMatch(
      /^The candidate recorded this scroller moving 640px; the baseline did not\. The baseline was captured without scroll-container recording \(MotionPR 0\.3\.0-alpha or earlier, or capture\.scrollContainers: false\)/,
    );
    const removed = await differences([await container()], [], {
      baseline: true,
      candidate: false,
    });
    expect(removed[0]!.severity).toBe("uncertain");
    // A configured severity still applies, and the document scroller is always recorded.
    const configured = await differences(
      [],
      [await container()],
      { baseline: false, candidate: true },
      { "scroll-added": "critical" },
    );
    expect(configured[0]!.severity).toBe("critical");
    const document = await differences([], [lerpScroll(640, { source: "native" })], {
      baseline: false,
      candidate: true,
    });
    expect(document[0]!.severity).toBe("warning");
  });

  it("compares a container recorded on both sides like any scroller", async () => {
    const moved = { ...(await container()) };
    moved.samples = lerpScroll(1280, { source: "native" }).samples;
    moved.config = { scrollBehavior: "auto", scrollSnapType: "y mandatory" };
    const found = await differences([await container()], [moved], {
      baseline: true,
      candidate: true,
    });
    const details = found.map((d) => d.detail);
    expect(details).toContain("Scroll target 640px → 1280px (+640px)");
    expect(details).toContain("Scroll setting scrollSnapType: none → y mandatory");
    expect(found.find((d) => d.detail.startsWith("Scroll setting"))!.severity).toBe("info");
    expect(found.every((d) => d.scrollKey === "native:test-id:feed:vertical")).toBe(true);
  });
});

describe("native scrolls whose positions reached the page unevenly", () => {
  /**
   * A native smooth scroll (ease-out, one step per frame) as Firefox delivers it to the page:
   * from frame `late[0]` to `late[1]` every position arrives a frame late, so the page sees one
   * frame without a new position, then catches up with a double step. No event fires on a frame
   * without movement, so no sample is recorded for it.
   */
  function delivered(late: [number, number] | null, to = 1200): ScrollMotionRecord {
    const frames = 40;
    const at = (i: number) => Math.round(to * (1 - (1 - i / frames) ** 3));
    const samples: ScrollMotionRecord["samples"] = [sample(0, 0, to)];
    for (let i = 1; i <= frames; i++) {
      const shown = at(late && i >= late[0] && i <= late[1] ? i - 1 : i);
      if (shown !== samples.at(-1)!.animatedScroll) samples.push(sample(i * 16.667, shown, to));
    }
    samples.push(sample(frames * 16.667 + 300, to, to));
    return { ...lerpScroll(to, { source: "native" }), samples, config: {} };
  }

  it("tells uneven delivery from a position every frame", () => {
    expect(unevenDelivery(delivered(null))).toBe(false);
    expect(unevenDelivery(delivered([3, 12]))).toBe(true);
    // Scroll engines in the page set their positions themselves.
    expect(unevenDelivery({ ...delivered([3, 12]), source: "lenis" })).toBe(false);
  });

  it("grades curve and peak-velocity differences as uncertain, positions as usual", () => {
    const [same] = compareScrollRecords([delivered(null)], [delivered([2, 12])], config);
    const timing = same!.changes.filter((c) =>
      ["scroll-curve", "scroll-velocity"].includes(c.rule),
    );
    expect(timing.map((c) => c.rule)).toContain("scroll-curve");
    for (const change of timing) {
      expect(change.severity).toBe("uncertain");
      expect(change.message).toMatch(
        /\(uncertain: this native scroll's positions reached the page unevenly, up to a frame late\)$/,
      );
    }
    expect(same!.changes.filter((c) => c.rule === "scroll-position")).toEqual([]);
    const [moved] = compareScrollRecords([delivered([2, 12])], [delivered(null, 1500)], config);
    expect(moved!.changes.find((c) => c.kind === "scroll-target")).toMatchObject({
      severity: "warning",
      message: "Scroll target 1200px → 1500px (+300px)",
    });
  });

  it("keeps definite findings for even delivery and respects severity overrides", () => {
    const even = delivered(null);
    // A linear scroll of the same distance and duration, one position per frame.
    const linear: ScrollMotionRecord = {
      ...even,
      samples: [
        ...Array.from({ length: 41 }, (_, i) => sample(i * 16.667, 30 * i, 1200)),
        sample(40 * 16.667 + 300, 1200, 1200),
      ],
    };
    expect(unevenDelivery(linear)).toBe(false);
    const [definite] = compareScrollRecords([even], [linear], config);
    expect(definite!.changes.find((c) => c.rule === "scroll-curve")!.severity).toBe("warning");
    const [overridden] = compareScrollRecords([delivered(null)], [delivered([2, 12])], {
      ...config,
      severity: { "scroll-curve": "warning" },
    });
    expect(overridden!.changes.find((c) => c.rule === "scroll-curve")!.severity).toBe("warning");
  });
});
