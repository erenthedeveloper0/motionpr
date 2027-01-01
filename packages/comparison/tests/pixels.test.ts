import { describe, expect, it } from "vitest";
import {
  parseCaptureBundle,
  pixelComparisonSchema,
  type CaptureBundle,
  type PixelMotionRecord,
} from "@motionpr/core";
import { compareCaptures, comparePixelRecords, pixelMetrics } from "../src/index.ts";
import { bundle, checkpoint, config, element, scenario } from "./helpers.ts";

const cfg = config();

interface PictureOptions {
  distance?: number;
  /** Direction in degrees (0 right, 90 down); null turns and grows in place. */
  angle?: number | null;
  duration?: number;
  ease?: (t: number) => number;
  fps?: number;
  /** When the first picture after the start was shown, as a share of a frame. */
  phase?: number;
  /** Frames missed when it began. */
  missed?: number;
  /** Position error of every picture (px), alternating: what estimating from pixels leaves. */
  noise?: number;
  /** Brightness change over the whole movement, for pictures that do not move. */
  fade?: number;
  delay?: number;
}

const easeInOut = (t: number) => (t < 0.5 ? 2 * t * t : 1 - 2 * (1 - t) ** 2);

/** What a canvas on which something moved once looks like in a capture. */
function picture(o: PictureOptions = {}, over: Partial<PixelMotionRecord> = {}): PixelMotionRecord {
  const { distance = 300, angle = 0, duration = 400, ease = easeInOut, fps = 60 } = o;
  const { phase = 0.5, missed = 0, noise = 0, fade = 0, delay = 0 } = o;
  const frame = 1000 / fps;
  const samples: PixelMotionRecord["samples"] = [
    { time: delay, x: 0, y: 0, travel: 0, coverage: 0, change: 0 },
  ];
  const rad = ((angle ?? 0) * Math.PI) / 180;
  let before = 0;
  for (let i = missed; ; i++) {
    const t = Math.min(duration, (i + phase) * frame);
    const p = ease(t / duration);
    const travel = fade ? 0 : distance * p + (t < duration && i % 2 ? noise : 0);
    samples.push({
      time: delay + (i + phase) * frame,
      x: angle === null ? 0 : travel * Math.cos(rad),
      y: angle === null ? 0 : travel * Math.sin(rad),
      travel,
      coverage: 0.05,
      change: fade * (p - before),
    });
    before = p;
    if (t === duration) break;
  }
  return {
    id: "canvas:test-id:scene",
    kind: "canvas",
    context: "2d",
    element: element("test-id:scene", { tag: "canvas" }),
    size: { width: 800, height: 450 },
    grid: { width: 128, height: 72, scale: 6.25 },
    clock: "window",
    samples,
    region: { x: 75, y: 155, width: 390, height: 90 },
    running: false,
    endless: false,
    completeness: { status: "complete", reasons: [] },
    meta: {},
    ...over,
  };
}

const compare = (b: PixelMotionRecord, c: PixelMotionRecord, options = cfg) =>
  comparePixelRecords([b], [c], options)[0]!;
const kinds = (b: PixelMotionRecord, c: PixelMotionRecord, options = cfg) =>
  compare(b, c, options).changes.map((x) => [x.kind, x.severity]);

describe("pixelMetrics", () => {
  it("derives distance, direction, duration, speed and the normalized curve", () => {
    const m = pixelMetrics(picture({ angle: 30 }));
    expect(m).toMatchObject({ measure: "travel", distance: 300, angle: 30, travel: 300 });
    expect(Math.abs(m.duration! - 400)).toBeLessThan(25);
    // Ease-in-out is twice as fast in the middle as on average.
    expect(m.peakSpeed).toBeGreaterThan(m.meanSpeed * 1.7);
    expect(m.peakSpeed).toBeLessThan(m.meanSpeed * 2.2);
    expect(m.curve).toHaveLength(33);
    expect(m.curve![0]).toBe(0);
    expect(m.curve!.at(-1)).toBeGreaterThan(0.99);
    expect(Math.abs(m.curve![16]! - 0.5)).toBeLessThan(0.05);
    expect(m.velocityCurve).toHaveLength(33);
  });

  it("gives a turn a path, but no direction", () => {
    expect(pixelMetrics(picture({ angle: null }))).toMatchObject({
      travel: 300,
      distance: 0,
      angle: null,
    });
  });

  it("measures a fade by how much it changes", () => {
    const m = pixelMetrics(picture({ fade: 0.4 }));
    expect(m).toMatchObject({ measure: "change", distance: 0, travel: 0, angle: null });
    expect(Math.abs(m.duration! - 400)).toBeLessThan(25);
    expect(m.curve!.at(-1)).toBeGreaterThan(0.99);
  });

  it("does not take a pause in the middle for the end", () => {
    const record = picture();
    const held = record.samples.map((s, i) => (i > 12 ? { ...s, time: s.time + 500 } : s));
    held.splice(13, 0, { ...held[12]!, time: held[12]!.time + 490, coverage: 0, change: 0 });
    expect(Math.abs(pixelMetrics({ ...record, samples: held }).duration! - 900)).toBeLessThan(25);
  });

  it("has no movement without samples, or with a single one", () => {
    for (const samples of [[], picture().samples.slice(0, 1)])
      expect(pixelMetrics(picture({}, { samples }))).toMatchObject({
        travel: 0,
        duration: null,
        curve: null,
        peakSpeed: 0,
      });
  });
});

describe("comparePixelRecords", () => {
  it.each<[string, PictureOptions, PictureOptions]>([
    ["another moment of the first picture", { phase: 0.1 }, { phase: 0.95 }],
    ["a pixel of error in every picture", {}, { noise: 2, distance: 304 }],
    ["a frame missed as it began", {}, { missed: 1 }],
    ["60 against 50 frames a second", {}, { fps: 50 }],
    ["30 frames a second with a missed one", { fps: 30 }, { fps: 30, missed: 1, phase: 0.2 }],
    ["a later start", {}, { delay: 700 }],
    ["a turn with noise", { angle: null }, { angle: null, distance: 320, noise: 3 }],
    ["a fade with a missed frame", { fade: 0.4 }, { fade: 0.42, missed: 1 }],
  ])("finds no change in %s", (_name, b, c) => {
    expect(compare(picture(b), picture(c))).toMatchObject({
      status: "unchanged",
      severity: null,
      changes: [],
    });
    expect(kinds(picture(c), picture(b))).toEqual([]);
  });

  it("reports another distance, with the speed it takes", () => {
    const result = compare(picture(), picture({ distance: 360 }));
    expect(result).toMatchObject({ status: "changed", severity: "warning" });
    expect(result.changes).toEqual([
      expect.objectContaining({
        kind: "pixel-distance",
        rule: "pixel-path",
        before: 300,
        after: 360,
        delta: 60,
        unit: "px",
        measurement: "estimated",
        severity: "warning",
        message: "Picture moves 300px → 360px (+60px)",
      }),
    ]);
    expect(pixelComparisonSchema.parse(result)).toEqual(result);
    expect(kinds(picture(), picture({ distance: 325 }))).toEqual([["pixel-distance", "info"]]);
  });

  it("reports another direction, also across ±180°", () => {
    expect(kinds(picture({ angle: 170 }), picture({ angle: -160 }))).toEqual([
      ["pixel-direction", "warning"],
    ]);
    const [change] = compare(picture({ angle: 170 }), picture({ angle: -175 })).changes;
    expect(change).toMatchObject({ kind: "pixel-direction", delta: 15, severity: "info" });
    expect(kinds(picture({ angle: 0 }), picture({ angle: 180 }))).toEqual([
      ["pixel-direction", "warning"],
    ]);
  });

  it("does not speak of directions within a pixel of the copies: a small turn of a short way", () => {
    expect(
      kinds(picture({ distance: 24, angle: 0 }), picture({ distance: 24, angle: 12 })),
    ).toEqual([]);
  });

  it("reports another duration", () => {
    const changes = compare(picture(), picture({ duration: 600 })).changes;
    expect(changes.find((c) => c.kind === "pixel-duration")).toMatchObject({
      severity: "warning",
      unit: "ms",
      measurement: "estimated",
    });
    // The same way in more time is slower, and no other easing.
    expect(changes.map((c) => c.kind).sort()).toEqual(["pixel-duration", "pixel-velocity"]);
  });

  it("reports another easing of the same way and time", () => {
    const result = compare(picture(), picture({ ease: (t) => t }));
    expect(result.changes.map((c) => c.kind)).toContain("pixel-curve");
    expect(result.changes.some((c) => ["pixel-distance", "pixel-duration"].includes(c.kind))).toBe(
      false,
    );
    expect(result.curve!.maxDeviation).toBeGreaterThan(0.06);
    const strong = compare(
      picture({ ease: (t) => 1 - (1 - t) ** 3 }),
      picture({ ease: (t) => t ** 3 }),
    );
    expect(strong.changes.find((c) => c.kind === "pixel-curve")).toMatchObject({
      severity: "warning",
    });
  });

  it("reports a picture that only fades now, and the other way round", () => {
    expect(compare(picture(), picture({ fade: 0.4 })).changes[0]).toMatchObject({
      kind: "pixel-distance",
      severity: "warning",
      message: "The picture no longer moves (before: 300px); it only changes in place",
    });
    expect(compare(picture({ fade: 0.4 }), picture()).changes[0]!.message).toBe(
      "The picture now moves 300px; before it only changed in place",
    );
  });

  it("measures turns with wider tolerances, and still finds them longer", () => {
    expect(kinds(picture({ angle: null }), picture({ angle: null, distance: 330 }))).toEqual([]);
    expect(
      kinds(picture({ angle: null }), picture({ angle: null, distance: 420 })).map(([k]) => k),
    ).toContain("pixel-distance");
  });

  it("compares a picture that never rests by its mean speed only, and only as uncertain", () => {
    const loop = (distance: number, at = 0) =>
      picture({ distance, duration: 5000, ease: (t) => t, phase: at }, { endless: true });
    expect(kinds(loop(3000), loop(3000, 0.9))).toEqual([]);
    expect(kinds(loop(3000), loop(4800))).toEqual([["pixel-velocity", "uncertain"]]);
    expect(compare(picture(), loop(3000)).changes).toEqual([
      expect.objectContaining({
        kind: "pixel-duration",
        after: "never rests",
        severity: "warning",
      }),
    ]);
    expect(compare(loop(3000), picture()).changes[0]!.message).toContain("now comes to rest after");
  });

  it("times videos on their own clock, whenever the page got to show their pictures", () => {
    const film = (late: number, rate = 1): PixelMotionRecord => {
      const base = picture({ duration: 1000, fps: 25, ease: (t) => t });
      return {
        ...base,
        id: "video:test-id:film",
        kind: "video",
        context: null,
        clock: "media",
        samples: base.samples.map((s, i) => ({
          ...s,
          mediaTime: s.time,
          time: s.time / rate + (i > 8 ? late : 0),
        })),
        meta: { duration: 1200, loop: false, playbackRate: rate },
      };
    };
    expect(kinds(film(0), film(400))).toEqual([]);
    expect(compare(film(0), film(0, 1.5)).changes).toEqual([
      expect.objectContaining({
        kind: "pixel-duration",
        property: "playbackRate",
        before: 1,
        after: 1.5,
        measurement: "measured",
        severity: "warning",
      }),
    ]);
    const looping = film(0);
    looping.meta = { ...looping.meta, loop: true };
    expect(compare(film(0), looping).changes[0]!.message).toBe("The video now loops");
    // One side without the video's clock: both on the window's.
    const { clock: _clock, ...rest } = film(400);
    expect(kinds(film(0), { ...rest, clock: "window" }).map(([k]) => k)).toContain(
      "pixel-duration",
    );
  });

  it("is uncertain about elements known only by their place in the page", () => {
    const weak = (o: PictureOptions) =>
      picture(o, { id: "canvas:path:main>canvas", element: element("path:main>canvas") });
    expect(kinds(weak({}), weak({ distance: 400 }))).toContainEqual([
      "pixel-distance",
      "uncertain",
    ]);
    expect(
      kinds(weak({}), weak({ distance: 400 }), config({ uncertainOnLowConfidence: false })),
    ).toContainEqual(["pixel-distance", "warning"]);
  });

  it("marks what was only partly recorded as incomplete", () => {
    const partial = picture(
      { distance: 400 },
      { completeness: { status: "partial", reasons: ["Its bitmap changed size."] } },
    );
    expect(compare(picture(), partial).changes[0]).toMatchObject({ measurement: "incomplete" });
  });

  it("says nothing about pictures it may not read", () => {
    const blocked = picture(
      {},
      {
        samples: [],
        region: null,
        completeness: { status: "metadata-only", reasons: ["Not recorded"] },
      },
    );
    expect(compare(blocked, picture()).changes).toEqual([]);
    expect(compare(blocked, blocked)).toMatchObject({ status: "unchanged", changes: [] });
  });

  it("follows the configured tolerances and severities", () => {
    expect(
      kinds(
        picture(),
        picture({ distance: 360 }),
        config({ pixels: { distanceTolerance: 0.3, velocityTolerance: 0.5 } }),
      ),
    ).toEqual([]);
    expect(
      kinds(
        picture(),
        picture({ distance: 360 }),
        config({ severity: { "pixel-path": "critical" } }),
      ),
    ).toEqual([["pixel-distance", "critical"]]);
    expect(
      compare(picture(), picture({ distance: 360 }), config({ severity: { "pixel-path": "off" } })),
    ).toMatchObject({ status: "unchanged", changes: [] });
  });
});

describe("pixel motion in a comparison", () => {
  const capture = (
    records: PixelMotionRecord[] | undefined,
    { on = records !== undefined, browser = "chromium" as "chromium" | "webkit" } = {},
  ): CaptureBundle => {
    const base = bundle([
      scenario("hero", [checkpoint("open", [], records ? { pixelMotion: records } : {})]),
    ]);
    return {
      ...base,
      settings: { ...base.settings, pixelMotion: on },
      environment: {
        ...base.environment,
        browser: { ...base.environment.browser, name: browser },
      },
    };
  };
  const run = (b: CaptureBundle, c: CaptureBundle, options = cfg) =>
    compareCaptures({
      baseline: { bundle: b, dir: "." },
      candidate: { bundle: c, dir: "." },
      config: { ...options, visual: { ...options.visual, enabled: false } },
      allowCrossBrowser: true,
    });

  it("reports changes as differences that name the picture", async () => {
    const result = await run(capture([picture()]), capture([picture({ distance: 360 })]));
    expect(result.differences).toEqual([
      expect.objectContaining({
        severity: "warning",
        category: "property",
        scenarioKey: "hero@default",
        checkpoint: "open",
        animationKey: null,
        pixelKey: "canvas:test-id:scene",
        source: "canvas",
        title: "Canvas scene: Picture moves 300px → 360px (+60px)",
        measurement: "estimated",
      }),
    ]);
    expect(result.scenarios[0]!.checkpoints[0]).toMatchObject({
      status: "changed",
      pixels: [{ key: "canvas:test-id:scene", status: "changed" }],
    });
  });

  it("reports a picture that stopped moving as critical, and a new one as a warning", async () => {
    const gone = await run(capture([picture()]), capture([]));
    expect(gone.differences).toEqual([
      expect.objectContaining({
        severity: "critical",
        category: "removed",
        title: "Canvas scene: nothing moves in its picture any more",
      }),
    ]);
    const added = await run(capture([]), capture([picture()]));
    expect(added.differences).toMatchObject([{ severity: "warning", category: "added" }]);
  });

  it("is uncertain when one capture did not watch pictures: a baseline from before", async () => {
    const result = await run(capture(undefined), capture([picture()]));
    expect(result.differences).toMatchObject([{ severity: "uncertain", category: "added" }]);
    expect(result.differences[0]!.detail).toContain("capture.pixelMotion");
    const off = await run(capture([picture()]), capture(undefined));
    expect(off.differences).toMatchObject([{ severity: "uncertain", category: "removed" }]);
  });

  it("is uncertain about a picture that appeared but could not be read", async () => {
    const blocked = picture(
      {},
      {
        samples: [],
        region: null,
        completeness: { status: "metadata-only", reasons: ["Not recorded"] },
      },
    );
    const result = await run(capture([]), capture([blocked]));
    expect(result.differences).toMatchObject([{ severity: "uncertain" }]);
  });

  it("is uncertain about everything measured in two engines", async () => {
    const result = await run(
      capture([picture()]),
      capture([picture({ distance: 400, duration: 700 })], { browser: "webkit" }),
    );
    expect(result.differences.length).toBeGreaterThan(1);
    expect(new Set(result.differences.map((d) => d.severity))).toEqual(new Set(["uncertain"]));
  });

  it("leaves comparisons of captures without it as they were", async () => {
    const result = await run(capture(undefined), capture(undefined));
    expect(result.differences).toEqual([]);
    expect(result.scenarios[0]!.checkpoints[0]).not.toHaveProperty("pixels");
  });

  it("reads captures written before it existed, which did not watch pictures", () => {
    const old = JSON.parse(JSON.stringify(capture(undefined))) as CaptureBundle;
    delete (old.settings as Partial<CaptureBundle["settings"]>).pixelMotion;
    const read = parseCaptureBundle(old);
    expect(read.settings.pixelMotion).toBe(false);
    expect(read.scenarios[0]!.checkpoints[0]!.pixelMotion).toBeUndefined();
  });
});
