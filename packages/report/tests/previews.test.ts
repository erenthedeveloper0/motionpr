import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PNG } from "pngjs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { compareCaptures } from "@motionpr/comparison";
import {
  comparisonConfigSchema,
  frameAt,
  type CaptureBundle,
  type Checkpoint,
  type ComparisonResult,
} from "@motionpr/core";
import { encodeApng, type ApngFrame } from "../src/generator/apng.ts";
import { generateReport, REPORT_DATA_PLACEHOLDER } from "../src/generator/index.ts";
import { decodePng } from "../src/generator/png.ts";
import { motionRegion, previewTimes, writePreviews } from "../src/generator/previews.ts";
import { anim, bundle, checkpoint, scenario } from "../../comparison/tests/helpers.ts";
import { readApng } from "./apng-reader.ts";

const TEMPLATE = `<!doctype html><script id="motionpr-report-data" type="application/json">${REPORT_DATA_PLACEHOLDER}</script>`;

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "motionpr-previews-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** Deterministic noise-free test pixels: a gradient that changes with `seed`. */
function pixels(width: number, height: number, seed: number): Buffer {
  const data = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4;
      data[o] = (x * 7 + seed * 13) & 0xff;
      data[o + 1] = (y * 5 + seed * 29) & 0xff;
      data[o + 2] = (x * y + seed) & 0xff;
      data[o + 3] = 255;
    }
  return data;
}

function region(canvas: Buffer, width: number, r: { x: number; y: number; w: number; h: number }) {
  const out = Buffer.alloc(r.w * r.h * 4);
  for (let y = 0; y < r.h; y++)
    canvas.copy(
      out,
      y * r.w * 4,
      ((r.y + y) * width + r.x) * 4,
      ((r.y + y) * width + r.x + r.w) * 4,
    );
  return out;
}

describe("encodeApng", () => {
  it("writes a looping APNG whose frames read back as given", () => {
    const full = pixels(40, 30, 1);
    const patch = pixels(10, 8, 2);
    const frames: ApngFrame[] = [
      { x: 0, y: 0, width: 40, height: 30, data: full, delay: 400 },
      { x: 5, y: 6, width: 10, height: 8, data: patch, delay: 33.4 },
      { x: 30, y: 22, width: 10, height: 8, data: pixels(10, 8, 3), delay: 1200 },
    ];
    const apng = readApng(encodeApng(40, 30, frames));
    expect(apng.chunks).toEqual([
      "IHDR",
      "acTL",
      "fcTL",
      "IDAT",
      "fcTL",
      "fdAT",
      "fcTL",
      "fdAT",
      "IEND",
    ]);
    expect(apng.sequence).toEqual([0, 1, 2, 3, 4]);
    expect(apng.plays).toBe(0);
    expect(apng.frames.map((f) => [f.x, f.y, f.width, f.height, f.delay])).toEqual([
      [0, 0, 40, 30, 400],
      [5, 6, 10, 8, 33],
      [30, 22, 10, 8, 1200],
    ]);
    expect(apng.frames.every((f) => f.dispose === 0 && f.blend === 0)).toBe(true);
    // RGB: alpha comes back opaque, colours as given.
    expect(apng.canvases[0]).toEqual(full);
    expect(region(apng.canvases[1]!, 40, { x: 5, y: 6, w: 10, h: 8 })).toEqual(patch);
    expect(region(apng.canvases[1]!, 40, { x: 0, y: 0, w: 5, h: 30 })).toEqual(
      region(full, 40, { x: 0, y: 0, w: 5, h: 30 }),
    );
    // A viewer without APNG support shows the first frame.
    const still = PNG.sync.read(encodeApng(40, 30, frames));
    expect([still.width, still.height]).toEqual([40, 30]);
    expect(still.data).toEqual(full);
  });

  it("refuses frames that do not fit", () => {
    const ok = { x: 0, y: 0, width: 4, height: 4, data: pixels(4, 4, 0), delay: 10 };
    expect(() => encodeApng(8, 8, [ok])).toThrow(/whole canvas/);
    expect(() => encodeApng(4, 4, [])).toThrow(/whole canvas/);
    expect(() => encodeApng(4, 4, [ok, { ...ok, x: 1 }])).toThrow(/does not fit/);
    expect(() => encodeApng(4, 4, [ok, { ...ok, data: Buffer.alloc(3) }])).toThrow(/does not fit/);
  });
});

describe("decodePng", () => {
  it("reads RGB and RGBA screenshots with every row filter like pngjs", () => {
    const data = pixels(37, 23, 5);
    for (const colorType of [2, 6] as const)
      for (const filterType of [-1, 0, 1, 2, 3, 4]) {
        const file = PNG.sync.write({ width: 37, height: 23, data } as PNG, {
          colorType,
          filterType,
        });
        const raster = decodePng(file);
        const channels = colorType === 2 ? 3 : 4;
        expect(raster.channels, `${colorType}/${filterType}`).toBe(channels);
        const expected = PNG.sync.read(file).data;
        for (let i = 0, j = 0; i < 37 * 23; i++, j += channels)
          for (let k = 0; k < channels; k++)
            if (raster.data[j + k] !== expected[i * 4 + k])
              throw new Error(`pixel ${i} channel ${k} differs (${colorType}/${filterType})`);
      }
  });

  it("stops after the rows asked for, and leaves other formats to pngjs", () => {
    const data = pixels(16, 16, 9);
    const rgb = PNG.sync.write({ width: 16, height: 16, data } as PNG, { colorType: 2 });
    const top = decodePng(rgb, 4);
    expect(top.data.subarray(0, 16 * 3 * 4)).toEqual(decodePng(rgb).data.subarray(0, 16 * 3 * 4));
    expect(top.data.subarray(16 * 3 * 4).every((b) => b === 0)).toBe(true);
    const grey = PNG.sync.write({ width: 16, height: 16, data } as PNG, { colorType: 0 });
    const read = decodePng(grey);
    expect(read.channels).toBe(4);
    expect(Buffer.from(read.data)).toEqual(PNG.sync.read(grey).data);
    expect(() => decodePng(Buffer.from("not a png at all"))).toThrow(/Not a PNG/);
  });
});

describe("motionRegion and previewTimes", () => {
  const viewport = { width: 800, height: 600 };

  it("frames where elements move, with a margin, at a readable size and shape", () => {
    // Boxes from x 0 to 300 (100 wide, moving 200), y 0 to 100.
    const cp = checkpoint("open", [anim({ translateX: [0, 200] })]);
    expect(motionRegion([cp], viewport)).toEqual({ x: 0, y: 0, width: 324, height: 180 });
    // A thin band across the page is made taller (at most 3:1).
    const band = checkpoint("band", [anim({ translateX: [0, 600] })]);
    band.animations[0]!.samples.forEach((s) => (s.box = { x: 0, y: 300, width: 790, height: 10 }));
    const r = motionRegion([band], viewport)!;
    expect(r.width).toBe(800);
    expect(r.height).toBeGreaterThanOrEqual(266);
    expect(r.y + r.height / 2).toBeCloseTo(305, -1);
  });

  it("shows the whole viewport when nothing measurable moves or most of it does", () => {
    const none = checkpoint("none", [anim()]);
    none.animations[0]!.samples.forEach((s) => (s.box = null));
    expect(motionRegion([none], viewport)).toBeNull();
    const off = checkpoint("off", [anim()]);
    off.animations[0]!.samples.forEach((s) => (s.box = { x: 900, y: 0, width: 50, height: 50 }));
    expect(motionRegion([off], viewport)).toBeNull();
    const big = checkpoint("big", [anim()]);
    big.animations[0]!.samples.forEach((s) => (s.box = { x: 0, y: 0, width: 700, height: 500 }));
    expect(motionRegion([big], viewport)).toBeNull();
  });

  it("puts both sides on one clock from 0 to the longer window", () => {
    const b = checkpoint("x", [], { frameInterval: 100, window: { ...base.window, end: 300 } });
    const c = checkpoint("x", [], { frameInterval: 50, window: { ...base.window, end: 400 } });
    expect(previewTimes(b, c)).toEqual([0, 50, 100, 150, 200, 250, 300, 350, 400]);
    const long = checkpoint("x", [], {
      frameInterval: 10,
      window: { ...base.window, end: 60_000 },
    });
    const times = previewTimes(long, long);
    expect(times.length).toBeLessThanOrEqual(240);
    expect(times.at(-1)).toBe(60_000);
  });
});

const base = checkpoint("base", []);

interface Side {
  dir: string;
  bundle: CaptureBundle;
}

/**
 * Two captures of one checkpoint whose 100×100 square moves 200 px: in 300 ms in the baseline,
 * in 500 ms in the candidate. Frames every 100 ms are real PNGs (800×600) on disk.
 */
async function captures(extra: { frameFormat?: "png" | "jpeg" } = {}) {
  const make = async (side: string, duration: number): Promise<Side> => {
    const end = 600;
    const frames: Checkpoint["frames"] = [];
    const assets: CaptureBundle["assets"] = {};
    await mkdir(join(dir, side, "assets"), { recursive: true });
    for (let i = 0, t = 0; t <= end; i++, t += 100) {
      const x = Math.round(200 * Math.min(1, t / duration));
      const png = new PNG({ width: 800, height: 600 });
      png.data.fill(240);
      for (let y = 10; y < 110; y++)
        for (let px = x; px < x + 100; px++) {
          const o = (y * 800 + px) * 4;
          png.data[o] = 200;
          png.data[o + 1] = 40;
          png.data[o + 2] = 80;
        }
      const id = `${side}-${i}.png`;
      await writeFile(join(dir, side, "assets", id), PNG.sync.write(png, { colorType: 2 }));
      frames.push({ index: i, time: t, asset: id });
      assets[id] = {
        file: `assets/${id}`,
        format: extra.frameFormat ?? "png",
        width: 800,
        height: 600,
        bytes: 1,
      };
    }
    const record = anim({ duration, translateX: [0, 200] });
    record.samples.forEach((s) => (s.box = { ...s.box!, y: 10 }));
    const cp = checkpoint("open", [record], {
      frames,
      frameInterval: 100,
      window: { ...base.window, end },
    });
    return {
      dir: join(dir, side),
      bundle: bundle(
        [
          scenario("menu", [cp]),
          // Changed, but without frames on either side.
          scenario("toast", [checkpoint("shown", [anim({ key: "test-id:toast", duration })])]),
        ],
        { assets, id: side },
      ),
    };
  };
  const baseline = await make("baseline", 300);
  const candidate = await make("candidate", 500);
  const comparison = await compareCaptures({
    baseline,
    candidate,
    config: comparisonConfigSchema.parse({}),
    outputDir: join(dir, "comparison"),
  });
  return { baseline, candidate, comparison };
}

const OPTIONS = { max: 10, size: 400, crop: true };

function sources(s: { baseline: Side; candidate: Side }) {
  return {
    baseline: { dir: s.baseline.dir, value: s.baseline.bundle },
    candidate: { dir: s.candidate.dir, value: s.candidate.bundle },
  };
}

describe("writePreviews", () => {
  it("shows both sides of a changed checkpoint on one clock, cropped to the motion", async () => {
    const s = await captures();
    const out = join(dir, "report");
    const { previews, skipped } = await writePreviews({
      outputDir: out,
      ...sources(s),
      comparison: s.comparison,
      options: OPTIONS,
    });
    expect(previews).toHaveLength(1);
    const p = previews[0]!;
    expect(p).toMatchObject({
      file: "previews/01-menu-default-open.png",
      scenario: "menu@default",
      checkpoint: "open",
      // The region the square crosses (0–300 × 10–110) with a margin, at least 320×180.
      width: 324 * 2 + 6,
      height: 180 + 6 + 3,
    });
    expect(skipped).toEqual([
      {
        scenario: "toast@default",
        checkpoint: "shown",
        severity: expect.any(String),
        reason: "no-frames",
      },
    ]);
    // The report link opens where the time-aligned frames differ most.
    const cmp = s.comparison.scenarios[0]!.checkpoints[0]!;
    const peak = [...cmp.frameDivergence]
      .filter((d) => d.ratio !== null)
      .sort((a, b) => b.ratio! - a.ratio!)[0]!;
    expect(p.time).toBe(peak.time);
    expect(peak.time).toBeGreaterThan(0);

    const apng = readApng(await readFile(join(out, p.file)));
    expect([apng.width, apng.height]).toEqual([p.width, p.height]);
    expect(apng.frames).toHaveLength(p.frames);
    // Frames every 100 ms from 0 to 600, the first held 400 ms longer, the last 1200 ms.
    expect(apng.frames.map((f) => f.delay)).toEqual([500, 100, 100, 100, 100, 100, 1200]);
    // Each side shows its own frame for the frame's time, uncropped pixels 1:1 (no scaling).
    const decoded = new Map<string, Buffer>();
    const panel = async (side: Side, asset: string) => {
      if (!decoded.has(asset)) {
        const png = PNG.sync.read(await readFile(join(side.dir, "assets", asset)));
        decoded.set(asset, region(png.data, 800, { x: 0, y: 0, w: 324, h: 180 }));
      }
      return decoded.get(asset)!;
    };
    for (let i = 0, t = 0; i < apng.canvases.length; i++, t += 100) {
      const canvas = apng.canvases[i]!;
      const cb = s.baseline.bundle.scenarios[0]!.checkpoints[0]!;
      const cc = s.candidate.bundle.scenarios[0]!.checkpoints[0]!;
      expect(region(canvas, p.width, { x: 0, y: 0, w: 324, h: 180 })).toEqual(
        await panel(s.baseline, frameAt(cb.frames, t)!.asset),
      );
      expect(region(canvas, p.width, { x: 330, y: 0, w: 324, h: 180 })).toEqual(
        await panel(s.candidate, frameAt(cc.frames, t)!.asset),
      );
      // The clock fills with time: empty at 0, full at the end.
      const clock = region(canvas, p.width, { x: 0, y: 186, w: p.width, h: 1 });
      const filled = Array.from({ length: p.width }, (_, x) => clock[x * 4 + 2]! > 200).filter(
        Boolean,
      ).length;
      expect(filled).toBe(Math.round((p.width * t) / 600));
    }
  });

  it("puts the most severe checkpoints first and stops at max", async () => {
    const s = await captures();
    // Two more changed checkpoints in a copy of the comparison, the last one critical.
    const comparison: ComparisonResult = structuredClone(s.comparison);
    const menu = comparison.scenarios.find((x) => x.key === "menu@default")!;
    menu.checkpoints[0]!.severity = "info";
    const again = structuredClone(menu);
    again.key = "again@default";
    again.checkpoints[0]!.severity = "critical";
    comparison.scenarios.push(again);
    for (const side of [s.baseline, s.candidate]) {
      const copy = structuredClone(side.bundle.scenarios[0]!);
      copy.key = "again@default";
      side.bundle.scenarios.push(copy);
    }
    const { previews, skipped } = await writePreviews({
      outputDir: join(dir, "report"),
      ...sources(s),
      comparison,
      options: { ...OPTIONS, max: 1 },
    });
    expect(previews.map((p) => [p.file, p.severity])).toEqual([
      ["previews/01-again-default-open.png", "critical"],
    ]);
    // Skipped ones are listed in the same order: the toast's change outranks the info one.
    expect(skipped.map((x) => [x.scenario, x.severity, x.reason])).toEqual([
      ["toast@default", "warning", "no-frames"],
      ["menu@default", "info", "limit"],
    ]);
  });

  it("leaves out JPEG filmstrips", async () => {
    const s = await captures({ frameFormat: "jpeg" });
    const { previews, skipped } = await writePreviews({
      outputDir: join(dir, "report"),
      ...sources(s),
      comparison: s.comparison,
      options: OPTIONS,
    });
    expect(previews).toEqual([]);
    expect(skipped.map((x) => x.reason)).toEqual(["jpeg-frames", "no-frames"]);
  });

  it("shows the whole, scaled-down viewport without crop", async () => {
    const s = await captures();
    const { previews } = await writePreviews({
      outputDir: join(dir, "report"),
      ...sources(s),
      comparison: s.comparison,
      options: { ...OPTIONS, crop: false, size: 200 },
    });
    expect([previews[0]!.width, previews[0]!.height]).toEqual([200 * 2 + 6, 150 + 6 + 3]);
  });

  it("refuses unsafe frame references", async () => {
    const s = await captures();
    const asset = s.candidate.bundle.scenarios[0]!.checkpoints[0]!.frames[3]!.asset;
    s.candidate.bundle.assets[asset]!.file = "../../etc/passwd" as never;
    await expect(
      writePreviews({
        outputDir: join(dir, "report"),
        ...sources(s),
        comparison: s.comparison,
        options: OPTIONS,
      }),
    ).rejects.toMatchObject({ code: "REPORT_FAILED" });
  });
});

describe("generateReport with previews", () => {
  it("writes summary.md with the previews and links into the report", async () => {
    const s = await captures();
    const out = join(dir, "report");
    const report = await generateReport({
      outputDir: out,
      template: TEMPLATE,
      ...sources(s),
      comparison: { dir: join(dir, "comparison"), value: s.comparison },
      previews: OPTIONS,
      summary: "## MotionPR · Chromium\n",
    });
    expect(report.previews.map((p) => p.file)).toEqual(["previews/01-menu-default-open.png"]);
    expect(report.skippedPreviews).toHaveLength(1);
    expect(report.summaryPath).toBe(join(out, "summary.md"));
    const md = await readFile(report.summaryPath!, "utf8");
    expect(md.startsWith("## MotionPR · Chromium\n\n### Animated previews\n")).toBe(true);
    const t = report.previews[0]!.time;
    expect(md).toContain(
      `[![menu@default › open: baseline and current](previews/01-menu-default-open.png)](index.html#scenario=menu%40default&checkpoint=open&t=${t})`,
    );
    expect(md).toContain("- `toast@default` › shown: no filmstrip frames on one side");
  });

  it("removes the previews and summary of an earlier report it does not write again", async () => {
    const s = await captures();
    const out = join(dir, "report");
    await mkdir(join(out, "previews"), { recursive: true });
    await writeFile(join(out, "previews", "99-stale.png"), "old");
    await writeFile(join(out, "summary.md"), "old");
    const report = await generateReport({
      outputDir: out,
      template: TEMPLATE,
      ...sources(s),
      comparison: { dir: join(dir, "comparison"), value: s.comparison },
      previews: null,
    });
    expect(report.previews).toEqual([]);
    expect(report.summaryPath).toBeNull();
    expect(await readdir(out)).not.toContain("previews");
    expect(await readdir(out)).not.toContain("summary.md");
    // A capture-only report has no previews; max 0 writes none either.
    const capture = await generateReport({
      outputDir: out,
      template: TEMPLATE,
      candidate: sources(s).candidate,
      previews: OPTIONS,
      summary: "capture\n",
    });
    expect(capture.previews).toEqual([]);
    expect(await readFile(join(out, "summary.md"), "utf8")).toBe("capture\n");
    const none = await generateReport({
      outputDir: out,
      template: TEMPLATE,
      ...sources(s),
      comparison: { dir: join(dir, "comparison"), value: s.comparison },
      previews: { ...OPTIONS, max: 0 },
      summary: "x\n",
    });
    expect([none.previews, none.skippedPreviews]).toEqual([[], []]);
  });
});
