import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { generateReport, REPORT_DATA_PLACEHOLDER } from "../src/generator/index.ts";
import {
  ENGINE_LABEL,
  accessibilityFindings,
  assertReportData,
  boxAt,
  buildModel,
  differenceEngine,
  engineOf,
  findDifferenceTarget,
  kindLabel,
  frameAt,
  pixelAt,
  pixelMeasure,
  pixelPath,
  progressAt,
  resolveLink,
  scrollVelocities,
  stepTime,
  frameTimes,
  varyingChannels,
} from "../src/viewer/model.ts";
import { engineForDifference, matchesFilters } from "../src/viewer/components/Navigator.tsx";
import { enginesIn } from "../src/viewer/components/Scroll.tsx";
import { fuzzyScore } from "../src/viewer/components/Overlays.tsx";
import { anim, bundle, checkpoint, element, scenario } from "../../comparison/tests/helpers.ts";
import { compareCaptures, scrollMetrics } from "@motionpr/comparison";
import {
  comparisonConfigSchema,
  type PixelMotionRecord,
  type ReportData,
  type ScrollMotionRecord,
} from "@motionpr/core";

const TEMPLATE = `<!doctype html><html><body><script type="module">const x = "${REPORT_DATA_PLACEHOLDER}".length;</script><script id="motionpr-report-data" type="application/json">${REPORT_DATA_PLACEHOLDER}</script></body></html>`;

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "motionpr-report-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function fixture() {
  const frames = [
    { index: 0, time: 0, asset: "f0.png" },
    { index: 1, time: 100, asset: "f1.png" },
    { index: 2, time: 200, asset: "f2.png" },
  ];
  const assets = Object.fromEntries(
    frames.map((f) => [
      f.asset,
      { file: `assets/${f.asset}`, format: "png" as const, width: 10, height: 10, bytes: 4 },
    ]),
  );
  const b = bundle(
    [
      scenario("menu", [
        checkpoint("open", [anim({ duration: 300 }), anim({ key: "test-id:gone" })], { frames }),
      ]),
    ],
    { assets, id: "base" },
  );
  const evil = anim({ key: "test-id:label", duration: 300 });
  evil.element.label = "</script><script>alert(1)</script>";
  const c = bundle(
    [scenario("menu", [checkpoint("open", [anim({ duration: 520 }), evil], { frames })])],
    { assets, id: "cand" },
  );
  for (const side of ["b", "c"]) {
    await mkdir(join(dir, side, "assets"), { recursive: true });
    for (const f of frames) await writeFile(join(dir, side, "assets", f.asset), "png!");
  }
  const result = await compareCaptures({
    baseline: { dir: join(dir, "b"), bundle: b },
    candidate: { dir: join(dir, "c"), bundle: c },
    config: comparisonConfigSchema.parse({}),
  });
  return { b, c, result };
}

describe("generateReport", () => {
  it("embeds data inertly, copies assets once and leaves app code untouched", async () => {
    const { b, c, result } = await fixture();
    const out = join(dir, "report");
    const report = await generateReport({
      outputDir: out,
      template: TEMPLATE,
      baseline: { dir: join(dir, "b"), value: b },
      candidate: { dir: join(dir, "c"), value: c },
      comparison: { dir: join(dir, "cmp"), value: result },
    });
    const html = await readFile(report.indexPath, "utf8");
    expect(html).toContain(`const x = "${REPORT_DATA_PLACEHOLDER}".length;`);
    expect(html).not.toContain("</script><script>alert(1)");
    const json = html.slice(
      html.indexOf('type="application/json">') + 24,
      html.lastIndexOf("</script>"),
    );
    const data = assertReportData(JSON.parse(json));
    expect(data.mode).toBe("comparison");
    expect(data.candidate.scenarios[0]!.checkpoints[0]!.animations[1]!.element.label).toBe(
      "</script><script>alert(1)</script>",
    );
    expect((await readdir(join(out, "assets"))).sort()).toEqual(["f0.png", "f1.png", "f2.png"]);
    expect(data.candidate.assets["f0.png"]!.file).toBe("assets/f0.png");
  });

  it("accepts a formatter-wrapped data element (regression: reformatted template broke every report)", async () => {
    const { c } = await fixture();
    const template = `<html><body>
    <script id="motionpr-report-data" type="application/json">
      __MOTIONPR_REPORT_DATA__
    </script></body></html>`;
    const out = join(dir, "wrapped");
    await generateReport({
      outputDir: out,
      template,
      candidate: { dir: join(dir, "c"), value: c },
    });
    const html = await readFile(join(out, "index.html"), "utf8");
    expect(html).not.toContain("__MOTIONPR_REPORT_DATA__");
    expect(html).toContain('"kind":"motionpr-report"');
  });

  it("refuses templates with more than one data element", async () => {
    const { c } = await fixture();
    const el = `<script id="motionpr-report-data" type="application/json">__MOTIONPR_REPORT_DATA__</script>`;
    await expect(
      generateReport({
        outputDir: join(dir, "twice"),
        template: `<html>${el}${el}</html>`,
        candidate: { dir: join(dir, "c"), value: c },
      }),
    ).rejects.toThrow(/placeholder/);
  });

  it("refuses unsafe asset paths in capture data (security regression)", async () => {
    const { c } = await fixture();
    const evil = {
      ...c,
      assets: {
        "x.png": {
          file: "../../../etc/passwd",
          format: "png" as const,
          width: 1,
          height: 1,
          bytes: 1,
        },
      },
    };
    const el = `<script id="motionpr-report-data" type="application/json">__MOTIONPR_REPORT_DATA__</script>`;
    await expect(
      generateReport({
        outputDir: join(dir, "evil"),
        template: `<html>${el}</html>`,
        candidate: { dir: join(dir, "c"), value: evil },
      }),
    ).rejects.toThrow(/unsafe asset/);
  });

  it("refuses templates without the data element", async () => {
    const { c } = await fixture();
    await expect(
      generateReport({
        outputDir: join(dir, "r"),
        template: "<html></html>",
        candidate: { dir: join(dir, "c"), value: c },
      }),
    ).rejects.toThrow(/placeholder/);
  });
});

describe("viewer model", () => {
  async function model(): Promise<ReturnType<typeof buildModel>> {
    const { b, c, result } = await fixture();
    const data: ReportData = {
      kind: "motionpr-report",
      schemaVersion: 1,
      motionprVersion: "0",
      generatedAt: "",
      project: "p",
      mode: "comparison",
      baseline: b,
      candidate: c,
      comparison: result,
      notes: [],
    };
    return buildModel(data, "/demo/");
  }

  it("builds scenarios, checkpoints and tracks from the comparison", async () => {
    const m = await model();
    const cp = m.scenarios[0]!.checkpoints[0]!;
    expect(m.scenarios[0]!.changeCount).toBeGreaterThan(0);
    expect(cp.tracks.map((t) => t.status).sort()).toEqual(["added", "changed", "removed"]);
    const changed = cp.tracks.find((t) => t.status === "changed")!;
    expect(changed.baseline!.timing.duration).toBe(300);
    expect(changed.candidate!.timing.duration).toBe(520);
    expect(changed.label).toBe("panel");
  });

  it("resolves report links to a scenario, a checkpoint and a time within its window", async () => {
    const m = await model();
    const cp = m.scenarios[0]!.checkpoints[0]!;
    expect(resolveLink(m, { scenario: "menu@default", checkpoint: "open", time: 120 })).toEqual({
      scenarioKey: "menu@default",
      checkpointId: cp.id,
      time: 120,
    });
    // An unknown checkpoint opens the first; a time past the window its end.
    expect(resolveLink(m, { scenario: "menu@default", checkpoint: "nope", time: 1e9 })).toEqual({
      scenarioKey: "menu@default",
      checkpointId: cp.id,
      time: cp.duration,
    });
    expect(resolveLink(m, { scenario: "menu@default" })?.time).toBe(0);
    expect(resolveLink(m, { scenario: "missing@default" })).toBeNull();
    expect(resolveLink(m, null)).toBeNull();
  });

  it("resolves only safe asset paths", async () => {
    const m = await model();
    expect(m.assetUrl("f1.png")).toBe("/demo/assets/f1.png");
    expect(m.assetUrl("missing.png")).toBeNull();
    m.data.candidate.assets["f1.png"]!.file = "javascript:alert(1)";
    const again = buildModel(m.data, "");
    expect(again.assetUrl("f1.png")).toBeNull();
  });

  it("finds frames and steps through them", async () => {
    const m = await model();
    const cp = m.scenarios[0]!.checkpoints[0]!;
    const frames = cp.candidate!.frames;
    expect(frameAt(frames, 0)!.time).toBe(0);
    expect(frameAt(frames, 150)!.time).toBe(100);
    expect(frameAt(frames, 999)!.time).toBe(200);
    const times = frameTimes(cp);
    expect(stepTime(times, 0, 1)).toBe(100);
    expect(stepTime(times, 100, -1)).toBe(0);
    expect(stepTime(times, 200, 1)).toBe(200);
  });

  it("interpolates geometry and progress", async () => {
    const m = await model();
    const r = m.scenarios[0]!.checkpoints[0]!.tracks.find(
      (t) => t.status === "changed",
    )!.candidate!;
    expect(boxAt(r, 260)!.x).toBeCloseTo(100, 0);
    expect(progressAt(r, 260)).toBeCloseTo(0.5, 2);
    expect(progressAt(r, 9999)).toBeNull();
    expect(varyingChannels([r])).toEqual(expect.arrayContaining(["translateX", "x"]));
  });

  it("rejects foreign data", () => {
    expect(() => assertReportData({ kind: "other" })).toThrow(/MotionPR report data/);
  });
});

describe("Motion and the reduced-motion audit in the viewer", () => {
  it("labels Motion records by how they run", () => {
    const js = { ...anim({ type: "custom" }), source: "motion", driver: "javascript" as const };
    const waapi = { ...js, type: "web-animation" as const, driver: "waapi" as const };
    const layout = { ...js, meta: { motionValue: "layout", fromBox: "0,0 100×100" } };
    expect(engineOf(js)).toBe("motion");
    expect(ENGINE_LABEL[engineOf(waapi)]).toBe("Motion");
    expect([kindLabel(js), kindLabel(waapi), kindLabel(layout)]).toEqual([
      "Motion",
      "Motion · WAAPI",
      "Motion · layout",
    ]);
  });

  it("labels Lottie playbacks as Lottie, not as a custom adapter", () => {
    const record = { ...anim({ key: "test-id:stage" }), source: "lottie", type: "custom" as const };
    expect([engineOf(record), kindLabel(record)]).toEqual(["lottie", "Lottie"]);
    expect(ENGINE_LABEL.lottie).toBe("Lottie");
  });

  it("finds a checkpoint's reduced-motion findings in the candidate", () => {
    const record = anim({ key: "test-id:drawer" });
    const candidate = bundle([scenario("menu", [checkpoint("open", [record])])]);
    const finding = {
      rule: "large-translation",
      severity: "warning" as const,
      wcag: "2.3.3",
      scenario: "menu@default",
      checkpoint: "open",
      element: "test-id:drawer",
      animations: [record.id],
      properties: ["transform"],
      distance: 200,
      speed: 500,
      duration: 400,
      fullMotion: null,
      value: "moves 200px",
      allowed: "at most 48px",
      message: "test-id:drawer still moves 200px",
    };
    candidate.accessibility = {
      status: "passed",
      failOn: "never",
      rules: ["large-translation"],
      thresholds: { maxDistance: 48, maxScaleChange: 0.2, maxLoopDuration: 5000 },
      checked: {
        scenarios: 1,
        checkpoints: 1,
        animations: 1,
        fullMotionAnimations: null,
        scrollers: 0,
      },
      failedScenarios: [],
      counts: { critical: 0, warning: 1, info: 0 },
      findings: [finding],
    };
    const data = {
      kind: "motionpr-report",
      schemaVersion: 1,
      motionprVersion: "test",
      generatedAt: "2026-12-07T00:00:00.000Z",
      project: "test",
      mode: "capture",
      baseline: null,
      candidate,
      comparison: null,
      notes: [],
    } satisfies ReportData;
    const model = buildModel(data);
    const cp = model.scenarios[0]!.checkpoints[0]!;
    expect(accessibilityFindings(data, cp.id)).toEqual([finding]);
    expect(accessibilityFindings(data, cp.id, cp.tracks[0])).toEqual([finding]);
    expect(accessibilityFindings(data, "menu@default/closed")).toEqual([]);
  });
});

describe("canvases and videos in the viewer", () => {
  const picture = (
    key: string,
    distance: number,
    over: Partial<PixelMotionRecord> = {},
  ): PixelMotionRecord => ({
    id: `canvas:${key}`,
    kind: "canvas",
    context: "webgl2",
    element: element(key, { tag: "canvas" }),
    size: { width: 800, height: 450 },
    grid: { width: 128, height: 72, scale: 6.25 },
    clock: "window",
    samples: Array.from({ length: 21 }, (_, i) => ({
      time: i * 20,
      x: (distance * i) / 20,
      y: 0,
      travel: (distance * i) / 20,
      coverage: 0.1,
      change: 0.01,
    })),
    region: { x: 0, y: 0, width: 400, height: 100 },
    running: false,
    endless: false,
    completeness: { status: "complete", reasons: [] },
    meta: {},
    ...over,
  });
  const data = async (
    before: PixelMotionRecord[] | null,
    after: PixelMotionRecord[],
  ): Promise<ReportData> => {
    const side = (pixelMotion: PixelMotionRecord[]) => {
      const made = bundle([scenario("hero", [checkpoint("open", [], { pixelMotion })])]);
      return { ...made, settings: { ...made.settings, pixelMotion: true } };
    };
    const candidate = side(after);
    const baseline = before && side(before);
    const config = comparisonConfigSchema.parse({ visual: { enabled: false } });
    return {
      kind: "motionpr-report",
      schemaVersion: 1,
      motionprVersion: "0",
      generatedAt: "",
      project: "p",
      mode: baseline ? "comparison" : "capture",
      baseline,
      candidate,
      comparison:
        baseline &&
        (await compareCaptures({
          baseline: { dir, bundle: baseline },
          candidate: { dir, bundle: candidate },
          config,
        })),
      notes: [],
    };
  };

  it("shows each picture once, with what its comparison found", async () => {
    const m = buildModel(
      await data(
        [picture("test-id:hero", 300), picture("test-id:gone", 300)],
        [
          picture("test-id:hero", 420),
          picture("test-id:new", 300, { kind: "video", context: null, id: "video:test-id:new" }),
        ],
      ),
    );
    const cp = m.scenarios[0]!.checkpoints[0]!;
    expect(
      cp.pixels.map((p) => [p.key, p.label, p.detail, p.engine, p.status, p.severity]),
    ).toEqual([
      ["pixels:canvas:test-id:hero", "hero", "webgl2 canvas", "canvas", "changed", "warning"],
      ["pixels:canvas:test-id:gone", "gone", "webgl2 canvas", "canvas", "removed", "critical"],
      ["pixels:video:test-id:new", "new", "video", "video", "added", "warning"],
    ]);
    expect(cp.pixels[0]).toMatchObject({
      baseline: { samples: expect.any(Array) },
      candidate: { samples: expect.any(Array) },
      comparison: { key: "canvas:test-id:hero" },
    });
    expect(enginesIn(cp)).toEqual(["canvas", "video"]);
    expect([ENGINE_LABEL.canvas, ENGINE_LABEL.video]).toEqual(["Canvas", "Video"]);
  });

  it("leads from a difference to the picture it is about", async () => {
    const m = buildModel(
      await data([picture("test-id:hero", 300)], [picture("test-id:hero", 420)]),
    );
    const d = m.differences.find((x) => x.pixelKey)!;
    const target = findDifferenceTarget(m, d)!;
    expect(target).toMatchObject({ track: null, scroll: null });
    expect(target.pixels!.key).toBe("pixels:canvas:test-id:hero");
    expect(engineForDifference(m, d)).toBe("canvas");
    expect(differenceEngine({ ...d, pixelKey: "video:test-id:film" })).toBe("video");
    // Its checkpoint may be gone from a report that was cut down.
    expect(findDifferenceTarget(m, { ...d, checkpoint: "none" })!.pixels).toBeNull();
  });

  it("shows a single capture, and captures made before pictures were recorded", async () => {
    const m = buildModel(await data(null, [picture("test-id:hero", 300)]));
    expect(m.scenarios[0]!.checkpoints[0]!.pixels).toMatchObject([
      { status: "captured", baseline: null, comparison: null },
    ]);
    const old = await data(null, []);
    delete old.candidate.scenarios[0]!.checkpoints[0]!.pixelMotion;
    expect(buildModel(old).scenarios[0]!.checkpoints[0]!.pixels).toEqual([]);
  });

  it("reads how far a picture has come at a time, and how much it changed when it went nowhere", () => {
    const moving = picture("test-id:hero", 300);
    expect(pixelMeasure(moving)).toBe("travel");
    expect(pixelAt(moving, "travel", 210)).toBeCloseTo(157.5);
    expect(pixelAt(moving, "travel", 9999)).toBe(300);
    expect(pixelAt({ ...moving, samples: [] }, "travel", 0)).toBeUndefined();
    const fading = picture("test-id:hero", 0);
    expect(pixelMeasure(fading)).toBe("change");
    expect(pixelPath(fading, "change").at(-1)!.y).toBeCloseTo(0.21);
    expect(pixelPath(null, "travel")).toEqual([]);
  });
});

describe("viewer helpers", () => {
  it("draws the scroll speeds the metrics were measured from", () => {
    // Lenis in Chromium: the second frame ran late and reached the page 0.06 ms after the first.
    const at = (time: number, position: number, engineTime?: number) => ({
      time,
      animatedScroll: position,
      actualScroll: position,
      targetScroll: 400,
      progress: position / 400,
      velocity: 0,
      direction: 1,
      isScrolling: "smooth",
      isStopped: false,
      limit: 400,
      ...(engineTime === undefined ? {} : { engineTime }),
    });
    const record = (samples: ReturnType<typeof at>[]): ScrollMotionRecord => ({
      id: "lenis:window:vertical",
      source: "lenis",
      sessionId: "main",
      axis: "vertical",
      wrapper: null,
      config: {},
      samples,
      events: samples.length,
      prefersReducedMotion: false,
      completeness: { status: "complete", reasons: [] },
      meta: {},
    });
    const positions = [0, 60, 115, 165, 210, 250, 285, 315, 340, 360, 375, 387, 395, 400];
    const seen = (i: number) => (i === 2 ? 16.76 : i * 16.7);
    const config = comparisonConfigSchema.parse({});
    for (const r of [
      record(positions.map((p, i) => at(seen(i), p))),
      record(positions.map((p, i) => at(seen(i), p, 5000 + i * 16.7))),
    ]) {
      const drawn = Math.max(...scrollVelocities(r).map((p) => Math.abs(p.v)));
      expect(drawn).toBeCloseTo(scrollMetrics(r, config).peakVelocity, 2);
      expect(drawn).toBeLessThan(6);
    }
    expect(scrollVelocities(null)).toEqual([]);
    expect(scrollVelocities(record([at(0, 0), at(16.7, 400)]))).toEqual([]);
  });

  it("filters differences by category, severity and text", () => {
    const d = {
      id: "1",
      severity: "warning" as const,
      category: "timing" as const,
      scenarioKey: "nav@d",
      checkpoint: "open",
      animationKey: "a",
      scrollKey: null,
      source: "native",
      title: "Duration 300 → 520",
      detail: "",
      measurement: "measured" as const,
    };
    expect(matchesFilters(d, ["timing"], [], "")).toBe(true);
    expect(matchesFilters(d, ["changed"], [], "")).toBe(true);
    expect(matchesFilters(d, ["easing"], [], "")).toBe(false);
    expect(matchesFilters(d, [], ["critical"], "")).toBe(false);
    expect(matchesFilters(d, [], [], "520")).toBe(true);
  });

  it("scores fuzzy matches with contiguous matches first", () => {
    expect(fuzzyScore("nav", "Navigation menu")).toBeGreaterThan(
      fuzzyScore("nvm", "Navigation menu"),
    );
    expect(fuzzyScore("xyz", "Navigation")).toBe(0);
  });
});
