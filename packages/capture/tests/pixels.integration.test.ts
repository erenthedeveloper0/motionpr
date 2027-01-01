/**
 * Motion inside canvases and videos (`capture.pixelMotion`), captured for real in the engine named
 * by MOTIONPR_TEST_BROWSER (CI runs this file in Chromium, Firefox and WebKit). Fixture:
 * fixtures/pixels.html, whose query says what moves, what draws it, how far and for how long.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Browser } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  parseCaptureBundle,
  resolveConfig,
  type CaptureBundle,
  type Checkpoint,
  type MotionprConfig,
  type PixelMotionRecord,
  type ScenarioConfig,
} from "@motionpr/core";
import { compareCaptures, pixelMetrics } from "@motionpr/comparison";
import { launchBrowser, runCapture } from "../src/index.ts";
import { TEST_BROWSER } from "./helpers/browser.ts";
import { serveDirectory, type StaticServer } from "./helpers/static-server.ts";

const fixtures = fileURLToPath(new URL("./fixtures", import.meta.url));
let server: StaticServer;
/** The same files on another port, which makes it another origin. */
let elsewhere: StaticServer;
let browser: Browser;
let workDir: string;
/** What this browser can draw with here: a machine without a GPU may have no WebGL. */
let contexts: string[] = [];

beforeAll(async () => {
  [server, elsewhere] = await Promise.all([serveDirectory(fixtures), serveDirectory(fixtures)]);
  workDir = await mkdtemp(join(tmpdir(), "motionpr-pixels-"));
  browser = await launchBrowser(resolveConfig({ baseURL: server.url, scenarios: [{ id: "x" }] }), {
    browserName: TEST_BROWSER,
  });
  const page = await browser.newPage();
  contexts = await page.evaluate(() =>
    ["2d", "webgl", "webgl2"].filter((c) => document.createElement("canvas").getContext(c)),
  );
  await page.close();
});

afterAll(async () => {
  await browser?.close();
  await Promise.all([server?.close(), elsewhere?.close()]);
  await rm(workDir, { recursive: true, force: true });
});

let n = 0;
/** Captures one scenario per query: checkpoint `load`, a click on Go, checkpoint `go`. */
async function capture(
  queries: Record<string, string>,
  over: Omit<Partial<MotionprConfig>, "capture"> & { capture?: MotionprConfig["capture"] } = {},
): Promise<CaptureBundle> {
  const scenarios: ScenarioConfig[] = Object.entries(queries).map(([id, query]) => ({
    id,
    path: `/pixels.html?${query}`,
    steps: [
      { type: "waitFor", selector: "html[data-ready]", state: "attached" },
      { type: "waitForAnimations" },
      { type: "capture", label: "load" },
      { type: "click", selector: "[data-testid=go]" },
      { type: "waitForAnimations" },
      { type: "capture", label: "go" },
    ],
  }));
  const config = resolveConfig({
    baseURL: server.url,
    browser: { viewport: { width: 900, height: 620 } },
    scenarios,
    ...over,
    capture: {
      samples: 3,
      frames: { enabled: false },
      pixelMotion: true,
      concurrency: 2,
      ...over.capture,
    },
  });
  const { bundle } = await runCapture({
    config,
    rootDir: fixtures,
    outputDir: join(workDir, `run-${++n}`),
    browser,
  });
  for (const s of bundle.scenarios) expect(s.error?.message).toBeUndefined();
  // What the capture wrote is what the schema reads.
  return parseCaptureBundle(JSON.parse(JSON.stringify(bundle)));
}

const at = (bundle: CaptureBundle, id: string, label = "go"): Checkpoint =>
  bundle.scenarios.find((s) => s.id === id)!.checkpoints.find((c) => c.label === label)!;
const only = (checkpoint: Checkpoint): PixelMotionRecord => {
  expect(checkpoint.pixelMotion).toHaveLength(1);
  return checkpoint.pixelMotion![0]!;
};
const codes = (bundle: CaptureBundle, id: string) =>
  bundle.scenarios.find((s) => s.id === id)!.diagnostics.map((d) => d.code);

describe(`motion inside canvases (${TEST_BROWSER})`, () => {
  it("follows what is drawn, in the page's pixels, whatever the canvas's own size", async () => {
    const bundle = await capture({
      plain: "scene=slide",
      angled: "scene=slide&angle=30",
      coarse: "scene=slide&bitmap=400",
      closed: "scene=slide&shadow=1",
      small: "scene=small",
    });
    for (const id of ["plain", "coarse", "closed", "small"]) {
      const record = only(at(bundle, id));
      const m = pixelMetrics(record);
      expect(record).toMatchObject({ kind: "canvas", context: "2d", running: false });
      expect(Math.abs(m.distance - 300), `${id}: ${m.distance}px`).toBeLessThan(12);
      expect(Math.abs(m.angle!), id).toBeLessThan(2);
      expect(Math.abs(m.duration! - 400), `${id}: ${m.duration}ms`).toBeLessThan(90);
      expect(record.size).toEqual({ width: 800, height: 450 });
    }
    const angled = pixelMetrics(only(at(bundle, "angled")));
    expect(Math.abs(angled.angle! - 30)).toBeLessThan(2);
    expect(Math.abs(angled.distance - 300)).toBeLessThan(12);
    expect(only(at(bundle, "plain")).id).toBe("canvas:test-id:scene");
    expect(only(at(bundle, "closed")).element.key).toBe("test-id:widget >> test-id:scene");
    // The first picture of a canvas is not movement.
    for (const s of bundle.scenarios) expect(at(bundle, s.id, "load").pixelMotion).toEqual([]);
    // Nothing else moved: the picture is what the window starts with.
    const go = at(bundle, "plain");
    expect(go.window).toMatchObject({ origin: "trigger", trigger: { type: "click" } });
    expect(go.window.latency!).toBeGreaterThanOrEqual(0);
    expect(go.window.end).toBe(only(go).samples.at(-1)!.time);
    // The region holds the square's whole way (75 to 465 px) and not much more.
    const { region } = only(go);
    expect(region!.x).toBeLessThanOrEqual(80);
    expect(region!.x + region!.width).toBeGreaterThanOrEqual(455);
    expect(region!.x + region!.width).toBeLessThan(600);
  });

  it("follows WebGL canvases, whose picture is gone once it was shown", async (context) => {
    const webgl = contexts.filter((c) => c !== "2d");
    context.skip(!webgl.length, "this browser has no WebGL on this machine");
    const bundle = await capture(
      Object.fromEntries(webgl.map((c) => [c, `by=${c}&scene=slide&angle=20`])),
    );
    for (const c of webgl) {
      const record = only(at(bundle, c));
      const m = pixelMetrics(record);
      expect(record.context).toBe(c);
      expect(Math.abs(m.distance - 300), `${c}: ${m.distance}px`).toBeLessThan(12);
      expect(Math.abs(m.angle! - 20), c).toBeLessThan(2);
      expect(at(bundle, c, "load").pixelMotion).toEqual([]);
    }
  });

  it("follows a canvas that a worker draws, except in Firefox, and says so there", async () => {
    const bundle = await capture({ worker: "by=offscreen" });
    const record = only(at(bundle, "worker"));
    expect(record.context).toBe("offscreen");
    if (TEST_BROWSER === "firefox") {
      expect(record).toMatchObject({ samples: [], completeness: { status: "metadata-only" } });
      expect(codes(bundle, "worker")).toContain("PIXELS_NOT_READABLE");
    } else {
      expect(Math.abs(pixelMetrics(record).distance - 300)).toBeLessThan(12);
    }
  });

  it("measures turning, growing and fading, which go nowhere", async () => {
    const bundle = await capture({
      turn: "scene=rotate&distance=90",
      grow: "scene=zoom",
      fade: "scene=fade",
    });
    for (const id of ["turn", "grow"]) {
      const m = pixelMetrics(only(at(bundle, id)));
      expect(m, id).toMatchObject({ measure: "travel", angle: null });
      expect(m.travel, id).toBeGreaterThan(30);
    }
    const fade = only(at(bundle, "fade"));
    expect(pixelMetrics(fade)).toMatchObject({ measure: "change", distance: 0 });
    expect(fade.samples.reduce((sum, s) => sum + s.change, 0)).toBeGreaterThan(0.01);
  });

  it("measures pictures against the animation they belong to", async () => {
    const bundle = await capture({ both: "scene=slide&duration=600&box=1" });
    const go = at(bundle, "both");
    expect(go.animations).toHaveLength(1);
    // The window starts with the transition, whose start the browser knows exactly.
    expect(go.animations[0]!.startTime).toBe(0);
    const { samples } = only(go);
    expect(samples[1]!.time).toBeLessThan(150);
    expect(go.window.end).toBeGreaterThan(450);
    expect(go.window.end).toBe(samples.at(-1)!.time);
  });

  it("does not wait for a picture that never rests, and compares its speed only", async () => {
    const bundle = await capture({ loop: "loop=1&duration=900" }, { capture: { maxWindow: 1500 } });
    const record = only(at(bundle, "loop"));
    expect(record).toMatchObject({ endless: true, running: true });
    expect(pixelMetrics(record).meanSpeed).toBeGreaterThan(0.2);
    expect(at(bundle, "loop").window.end).toBeLessThanOrEqual(1500);
    expect(codes(bundle, "loop")).toContain("PIXELS_NEVER_REST");
    expect(codes(bundle, "loop")).not.toContain("ANIMATIONS_NOT_SETTLED");
  });

  it("says that a picture from another origin cannot be read", async () => {
    const bundle = await capture({
      foreign: `scene=slide&foreign=${encodeURIComponent(`${elsewhere.url}/photo.svg`)}`,
      own: `scene=slide&foreign=${encodeURIComponent(`${server.url}/photo.svg`)}`,
    });
    expect(only(at(bundle, "foreign"))).toMatchObject({
      samples: [],
      region: null,
      completeness: { status: "metadata-only" },
    });
    const found = bundle.scenarios[0]!.diagnostics.find((d) => d.code === "PIXELS_NOT_READABLE");
    expect(found).toMatchObject({ level: "warning", hint: expect.stringContaining("crossorigin") });
    expect(only(at(bundle, "own")).samples.length).toBeGreaterThan(5);
    expect(codes(bundle, "own")).not.toContain("PIXELS_NOT_READABLE");
  });

  it("records nothing of a still canvas, an ignored one, or more than six at once", async () => {
    const [still, ignored] = await Promise.all([
      capture({ still: "still=1", many: "more=8" }),
      capture({ ignored: "scene=slide" }, { ignore: { selectors: ["[data-testid=scene]"] } }),
    ]);
    expect(at(still, "still").pixelMotion).toEqual([]);
    expect(at(still, "still").window.end).toBe(0);
    expect(at(ignored, "ignored").pixelMotion).toEqual([]);
    expect(only(at(still, "many")).element.key).toBe("test-id:scene");
    expect(codes(still, "many")).toContain("PIXEL_SURFACES_LIMITED");
  });

  it("is off unless asked for: the page's canvases are left alone", async () => {
    const bundle = await capture({ off: "scene=slide" }, { capture: { pixelMotion: false } });
    expect(bundle.settings.pixelMotion).toBe(false);
    for (const label of ["load", "go"])
      expect(at(bundle, "off", label)).not.toHaveProperty("pixelMotion");
    expect(at(bundle, "off").window.end).toBe(0);
  });
});

describe(`motion inside videos (${TEST_BROWSER})`, () => {
  it("follows the film, on the film's own clock", async () => {
    const bundle = await capture({ film: "by=video", fast: "by=video&rate=1.5" });
    const film = only(at(bundle, "film"));
    expect(film).toMatchObject({
      id: "video:test-id:film",
      kind: "video",
      context: null,
      clock: "media",
      meta: { loop: false, playbackRate: 1 },
    });
    // The square goes 200 of the film's 320 px, shown at 2.5 times its size, in one second.
    for (const id of ["film", "fast"]) {
      const said = bundle.scenarios.find((s) => s.id === id)!.diagnostics.map((d) => d.message);
      expect(at(bundle, id).pixelMotion, `${id}: ${said.join("; ")}`).toHaveLength(1);
      const m = pixelMetrics(only(at(bundle, id)), true);
      expect(Math.abs(m.distance - 500), `${id}: ${m.distance}px`).toBeLessThan(15);
      expect(Math.abs(m.duration! - 1000), `${id}: ${m.duration}ms`).toBeLessThan(90);
    }
    expect(only(at(bundle, "fast")).meta).toMatchObject({ playbackRate: 1.5 });
  });

  it("waits for a film that starts late, and not for one that never does", async () => {
    const bundle = await capture(
      { late: "by=video&late=700", missing: "by=video&late=0&src=none.webm" },
      { capture: { waitForAnimationsTimeout: 4000 } },
    );
    const m = pixelMetrics(only(at(bundle, "late")), true);
    expect(Math.abs(m.distance - 500), `${m.distance}px`).toBeLessThan(15);
    expect(Math.abs(m.duration! - 1000), `${m.duration}ms`).toBeLessThan(90);
    expect(at(bundle, "missing").pixelMotion).toEqual([]);
    expect(codes(bundle, "missing")).not.toContain("ANIMATIONS_NOT_SETTLED");

    // One that is still loading is given up after `maxWindow`, like a picture that never rests.
    const stalled = await capture(
      { stalled: "by=video&late=10000" },
      { capture: { maxWindow: 800, waitForAnimationsTimeout: 4000 } },
    );
    expect(at(stalled, "stalled").pixelMotion).toEqual([]);
    expect(codes(stalled, "stalled")).not.toContain("ANIMATIONS_NOT_SETTLED");
  });
});

describe(`comparing pictures (${TEST_BROWSER})`, () => {
  it("finds each change of a canvas, and none between two captures of one build", async () => {
    const before = "scene=slide&duration=800";
    const [baseline, candidate] = await Promise.all([
      capture({
        same: before,
        farther: before,
        longer: before,
        easing: before,
        turned: before,
        stopped: before,
        faded: before,
      }),
      capture({
        same: before,
        farther: `${before}&distance=420`,
        longer: "scene=slide&duration=1300",
        easing: `${before}&easing=ease-in`,
        turned: `${before}&angle=25`,
        stopped: `${before}&still=1`,
        faded: "scene=fade&duration=800",
      }),
    ]);
    const settings = resolveConfig({ baseURL: "http://x", scenarios: [{ id: "x" }] }).comparison;
    const result = await compareCaptures({
      baseline: { bundle: baseline, dir: workDir },
      candidate: { bundle: candidate, dir: workDir },
      config: { ...settings, visual: { ...settings.visual, enabled: false } },
    });
    const found = (id: string) =>
      result.differences.filter(
        (d) => d.scenarioKey.startsWith(`${id}@`) && ["critical", "warning"].includes(d.severity),
      );
    const kinds = (id: string) =>
      result.scenarios
        .find((s) => s.id === id)!
        .checkpoints.flatMap((c) => c.pixels ?? [])
        .flatMap((p) => p.changes)
        .filter((c) => c.severity === "warning")
        .map((c) => c.kind);
    expect(found("same").map((d) => d.title)).toEqual([]);
    expect(kinds("farther")).toContain("pixel-distance");
    expect(kinds("longer")).toContain("pixel-duration");
    expect(kinds("easing")).toContain("pixel-curve");
    expect(kinds("turned")).toContain("pixel-direction");
    expect(kinds("faded")).toContain("pixel-distance");
    expect(found("stopped")).toMatchObject([
      { severity: "critical", category: "removed", pixelKey: "canvas:test-id:scene" },
    ]);
  });
});
