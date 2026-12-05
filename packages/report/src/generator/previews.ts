/**
 * Animated previews: each changed checkpoint of a comparison as an animated PNG, the baseline's
 * filmstrip on the left and the candidate's on the right, on one clock. Frames are picked as the
 * report viewer picks them (`frameAt`), cropped to where elements move and scaled down.
 */
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  ASSET_FILE_PATTERN,
  MotionprError,
  frameAt,
  type CaptureBundle,
  type Checkpoint,
  type CheckpointComparison,
  type ComparisonResult,
  type ReportPreview,
  type Severity,
  type SkippedPreview,
} from "@motionpr/core";
import { encodeApng, type ApngFrame } from "./apng.ts";
import { decodePng, type Raster } from "./png.ts";

/** Directory of the previews inside a report directory. */
export const PREVIEWS_DIR = "previews";

export interface PreviewOptions {
  /** Most previews, most severe checkpoints first. */
  max: number;
  /** Largest width and height of each side, in px. */
  size: number;
  /** Show where elements move (with a margin) instead of the whole viewport. */
  crop: boolean;
}

export interface PreviewSource {
  dir: string;
  value: CaptureBundle;
}

export interface WrittenPreviews {
  previews: ReportPreview[];
  skipped: SkippedPreview[];
}

interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface Image {
  width: number;
  height: number;
  data: Buffer;
}

/**
 * Colours of the canvas, the divider between the two sides (visible on light and dark pages),
 * the clock's track and its progress (the report's palette).
 */
const BACKGROUND = [11, 11, 14] as const;
const DIVIDER = [86, 86, 98] as const;
const TRACK = [44, 44, 52] as const;
const PROGRESS = [167, 139, 250] as const;
/** Gap between the two sides, and between them and the clock, in px. */
const GAP = 6;
const CLOCK = 3;
/** The first frame shows a little longer, and the last before the loop starts again. */
const START_HOLD = 400;
const END_HOLD = 1200;
/** Most frames in one preview; a longer window is sampled more coarsely. */
const MAX_TICKS = 240;
/** Shortest interval between two frames, in ms. */
const MIN_STEP = 1000 / 60;
/** Margin around the moving elements, and the smallest region shown, in CSS px. */
const MARGIN = 24;
const MIN_WIDTH = 320;
const MIN_HEIGHT = 180;
/** A region covering more of the viewport than this shows the whole viewport. */
const MOST = 0.6;

function sevRank(s: Severity | null): number {
  return s === "critical" ? 4 : s === "warning" ? 3 : s === "uncertain" ? 2 : s === "info" ? 1 : 0;
}

function slug(s: string): string {
  return (
    s
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40)
      .replace(/-+$/, "") || "x"
  );
}

/** Grows `[lo, hi)` around its centre to `size`, kept within `[0, limit)`. */
function grow(lo: number, hi: number, size: number, limit: number): [number, number] {
  if (hi - lo >= size) return [lo, hi];
  const target = Math.min(size, limit);
  let start = (lo + hi) / 2 - target / 2;
  start = Math.max(0, Math.min(start, limit - target));
  return [start, start + target];
}

/**
 * The part of the viewport where the checkpoint's elements move on either side (their border
 * boxes across every sample), with a margin, at least MIN_WIDTH × MIN_HEIGHT and not too narrow
 * or flat. Null when nothing measurable moves or the region covers most of the viewport.
 */
export function motionRegion(
  checkpoints: readonly Checkpoint[],
  viewport: { width: number; height: number },
): Rect | null {
  const { width: vw, height: vh } = viewport;
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const cp of checkpoints)
    for (const a of cp.animations)
      for (const s of a.samples) {
        const b = s.box;
        if (!b || !(b.width > 0) || !(b.height > 0)) continue;
        const bx0 = Math.max(0, b.x);
        const by0 = Math.max(0, b.y);
        const bx1 = Math.min(vw, b.x + b.width);
        const by1 = Math.min(vh, b.y + b.height);
        if (bx1 <= bx0 || by1 <= by0) continue;
        x0 = Math.min(x0, bx0);
        y0 = Math.min(y0, by0);
        x1 = Math.max(x1, bx1);
        y1 = Math.max(y1, by1);
      }
  if (x1 <= x0 || y1 <= y0) return null;
  [x0, x1] = grow(Math.max(0, x0 - MARGIN), Math.min(vw, x1 + MARGIN), MIN_WIDTH, vw);
  [y0, y1] = grow(Math.max(0, y0 - MARGIN), Math.min(vh, y1 + MARGIN), MIN_HEIGHT, vh);
  // Neither a sliver nor a banner: between 1:2 and 3:1.
  if (x1 - x0 > 3 * (y1 - y0)) [y0, y1] = grow(y0, y1, (x1 - x0) / 3, vh);
  if (y1 - y0 > 2 * (x1 - x0)) [x0, x1] = grow(x0, x1, (y1 - y0) / 2, vw);
  const rect = {
    x: Math.floor(x0),
    y: Math.floor(y0),
    width: Math.ceil(x1) - Math.floor(x0),
    height: Math.ceil(y1) - Math.floor(y0),
  };
  return rect.width * rect.height > MOST * vw * vh ? null : rect;
}

/** Source pixel ranges `[from, to)` that each of `count` target pixels averages. */
function spans(start: number, length: number, count: number, limit: number): Int32Array {
  const out = new Int32Array(count * 2);
  for (let i = 0; i < count; i++) {
    const a = Math.min(limit - 1, start + Math.floor((i * length) / count));
    const b = Math.min(limit, Math.max(a + 1, start + Math.floor(((i + 1) * length) / count)));
    out[i * 2] = a;
    out[i * 2 + 1] = b;
  }
  return out;
}

/** Crops `rect` out of `src` and scales it to `width` × `height` by averaging (box filter). */
function cropScale(src: Raster, rect: Rect, width: number, height: number): Buffer {
  const out = Buffer.alloc(width * height * 4);
  const xs = spans(rect.x, rect.width, width, src.width);
  const ys = spans(rect.y, rect.height, height, src.height);
  const d = src.data;
  const ch = src.channels;
  for (let ty = 0; ty < height; ty++) {
    const y0 = ys[ty * 2]!;
    const y1 = ys[ty * 2 + 1]!;
    for (let tx = 0; tx < width; tx++) {
      const x0 = xs[tx * 2]!;
      const x1 = xs[tx * 2 + 1]!;
      let r = 0;
      let g = 0;
      let b = 0;
      for (let y = y0; y < y1; y++) {
        for (let i = (y * src.width + x0) * ch, end = (y * src.width + x1) * ch; i < end; i += ch) {
          r += d[i]!;
          g += d[i + 1]!;
          b += d[i + 2]!;
        }
      }
      const n = (y1 - y0) * (x1 - x0);
      const o = (ty * width + tx) * 4;
      out[o] = Math.round(r / n);
      out[o + 1] = Math.round(g / n);
      out[o + 2] = Math.round(b / n);
      out[o + 3] = 255;
    }
  }
  return out;
}

function fill(canvas: Image, rect: Rect, rgb: readonly number[]): void {
  for (let y = rect.y; y < rect.y + rect.height; y++)
    for (let x = rect.x; x < rect.x + rect.width; x++) {
      const o = (y * canvas.width + x) * 4;
      canvas.data[o] = rgb[0]!;
      canvas.data[o + 1] = rgb[1]!;
      canvas.data[o + 2] = rgb[2]!;
      canvas.data[o + 3] = 255;
    }
}

function blit(canvas: Image, src: Buffer, x: number, width: number, height: number): void {
  for (let y = 0; y < height; y++)
    src.copy(canvas.data, (y * canvas.width + x) * 4, y * width * 4, (y + 1) * width * 4);
}

/** Bounding box of the pixels that differ between two canvases of one size; null if none. */
function changed(a: Image, b: Image): Rect | null {
  const pa = new Uint32Array(a.data.buffer, a.data.byteOffset, a.width * a.height);
  const pb = new Uint32Array(b.data.buffer, b.data.byteOffset, b.width * b.height);
  let x0 = a.width;
  let y0 = a.height;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < a.height; y++) {
    const row = y * a.width;
    for (let x = 0; x < a.width; x++) {
      if (pa[row + x] === pb[row + x]) continue;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      y1 = y;
    }
  }
  return x1 < 0 ? null : { x: x0, y: y0, width: x1 - x0 + 1, height: y1 - y0 + 1 };
}

function region(canvas: Image, rect: Rect): Buffer {
  const out = Buffer.alloc(rect.width * rect.height * 4);
  for (let y = 0; y < rect.height; y++) {
    const from = ((rect.y + y) * canvas.width + rect.x) * 4;
    canvas.data.copy(out, y * rect.width * 4, from, from + rect.width * 4);
  }
  return out;
}

/** Window time where the time-aligned frames of the two sides differ most (0 when unknown). */
function peakDivergence(cmp: CheckpointComparison, duration: number): number {
  let best: { time: number; ratio: number } | null = null;
  for (const d of cmp.frameDivergence)
    if (d.ratio !== null && (!best || d.ratio > best.ratio))
      best = { time: d.time, ratio: d.ratio };
  return best ? Math.min(Math.max(0, best.time), duration) : 0;
}

/** The window times of the preview: one clock for both sides, from 0 to the longer window. */
export function previewTimes(baseline: Checkpoint, candidate: Checkpoint): number[] {
  const duration = Math.max(baseline.window.end, candidate.window.end, 0);
  const intervals = [baseline.frameInterval, candidate.frameInterval].filter((i) => i > 0);
  let step = Math.max(MIN_STEP, intervals.length ? Math.min(...intervals) : MIN_STEP);
  if (duration / step > MAX_TICKS - 1) step = duration / (MAX_TICKS - 1);
  const times: number[] = [];
  for (let i = 0; i * step < duration - 0.5; i++) times.push(i * step);
  times.push(duration);
  return times;
}

class Frames {
  private readonly source: PreviewSource;
  private readonly rect: Rect | null;
  private readonly width: number;
  private readonly height: number;
  /**
   * Panels by asset id. Asset ids are content hashes, so the two sides of a preview share one
   * cache: a frame both captures have (often everything before the motion) is decoded once.
   */
  private readonly panels: Map<string, Buffer>;

  constructor(
    source: PreviewSource,
    rect: Rect | null,
    width: number,
    height: number,
    panels: Map<string, Buffer>,
  ) {
    this.source = source;
    this.rect = rect;
    this.width = width;
    this.height = height;
    this.panels = panels;
  }

  /** The asset as a panel: decoded, cropped and scaled (each asset once). */
  async panel(id: string): Promise<Buffer> {
    const cached = this.panels.get(id);
    if (cached) return cached;
    const asset = this.source.value.assets[id];
    if (!asset || !ASSET_FILE_PATTERN.test(asset.file))
      throw new MotionprError("REPORT_FAILED", `Refusing unsafe frame reference "${id}".`, {
        hint: "The capture was modified or corrupted. Re-create it with `motionpr capture`.",
      });
    // Rows below the region are not needed.
    const image = decodePng(
      await readFile(join(this.source.dir, asset.file)),
      this.rect ? this.rect.y + this.rect.height : Infinity,
    );
    const rect = this.rect ?? { x: 0, y: 0, width: image.width, height: image.height };
    const clipped = {
      x: Math.min(rect.x, image.width - 1),
      y: Math.min(rect.y, image.height - 1),
      width: 0,
      height: 0,
    };
    clipped.width = Math.max(1, Math.min(rect.width, image.width - clipped.x));
    clipped.height = Math.max(1, Math.min(rect.height, image.height - clipped.y));
    const panel = cropScale(image, clipped, this.width, this.height);
    this.panels.set(id, panel);
    return panel;
  }
}

/** The size of a frame: its asset's, or the viewport's. */
function frameSize(
  source: PreviewSource,
  checkpoint: Checkpoint,
  viewport: { width: number; height: number },
): { width: number; height: number } {
  const asset = source.value.assets[checkpoint.frames[0]!.asset];
  return asset ? { width: asset.width, height: asset.height } : viewport;
}

async function renderPreview(
  baseline: PreviewSource,
  candidate: PreviewSource,
  b: Checkpoint,
  c: Checkpoint,
  viewport: { width: number; height: number },
  options: PreviewOptions,
): Promise<{ png: Buffer; width: number; height: number; frames: number }> {
  const sb = frameSize(baseline, b, viewport);
  const sc = frameSize(candidate, c, viewport);
  const same = sb.width === sc.width && sb.height === sc.height;
  const rect = options.crop && same ? motionRegion([b, c], sb) : null;
  const area = rect ?? {
    x: 0,
    y: 0,
    width: Math.max(sb.width, sc.width),
    height: Math.max(sb.height, sc.height),
  };
  const scale = Math.min(1, options.size / area.width, options.size / area.height);
  const pw = Math.max(1, Math.round(area.width * scale));
  const ph = Math.max(1, Math.round(area.height * scale));
  const panels = new Map<string, Buffer>();
  const sides = [
    { frames: new Frames(baseline, rect, pw, ph, panels), checkpoint: b, x: 0 },
    { frames: new Frames(candidate, rect, pw, ph, panels), checkpoint: c, x: pw + GAP },
  ];
  const width = pw * 2 + GAP;
  const height = ph + GAP + CLOCK;
  const duration = Math.max(b.window.end, c.window.end, 0);
  const times = previewTimes(b, c);
  const out: (ApngFrame & { time: number })[] = [];
  let previous: Image | null = null;
  for (const time of times) {
    const canvas: Image = { width, height, data: Buffer.alloc(width * height * 4) };
    fill(canvas, { x: 0, y: 0, width, height }, BACKGROUND);
    fill(canvas, { x: pw + GAP / 2 - 1, y: 0, width: 2, height: ph }, DIVIDER);
    for (const side of sides) {
      const frame = frameAt(side.checkpoint.frames, time)!;
      blit(canvas, await side.frames.panel(frame.asset), side.x, pw, ph);
    }
    fill(canvas, { x: 0, y: ph + GAP, width, height: CLOCK }, TRACK);
    const progress = duration > 0 ? Math.round((width * time) / duration) : width;
    if (progress > 0) fill(canvas, { x: 0, y: ph + GAP, width: progress, height: CLOCK }, PROGRESS);
    const rect = previous ? changed(previous, canvas) : { x: 0, y: 0, width, height };
    if (rect) out.push({ ...rect, data: region(canvas, rect), delay: 0, time });
    previous = canvas;
  }
  out.forEach((frame, i) => {
    const next = out[i + 1];
    frame.delay = next ? next.time - frame.time : END_HOLD;
  });
  out[0]!.delay += START_HOLD;
  return { png: encodeApng(width, height, out), width, height, frames: out.length };
}

/**
 * Writes an animated preview of each changed checkpoint (both sides with PNG filmstrip frames)
 * to `<outputDir>/previews/`, most severe first, up to `options.max`; the previews of an earlier
 * report there are removed. Returns what was written and the changed checkpoints left out.
 */
export async function writePreviews(input: {
  outputDir: string;
  baseline: PreviewSource;
  candidate: PreviewSource;
  comparison: ComparisonResult;
  options: PreviewOptions;
}): Promise<WrittenPreviews> {
  const { outputDir, baseline, candidate, comparison, options } = input;
  const dir = join(outputDir, PREVIEWS_DIR);
  await rm(dir, { recursive: true, force: true });
  const baselineByKey = new Map(baseline.value.scenarios.map((s) => [s.key, s]));
  const candidateByKey = new Map(candidate.value.scenarios.map((s) => [s.key, s]));
  const changes = comparison.scenarios
    .flatMap((sc) =>
      sc.checkpoints
        .filter((cmp) => cmp.status === "changed")
        .map((cmp) => {
          const bs = baselineByKey.get(sc.key);
          const cs = candidateByKey.get(sc.key);
          return {
            scenario: sc.key,
            cmp,
            b: cmp.baselineIndex !== null ? (bs?.checkpoints[cmp.baselineIndex] ?? null) : null,
            c: cmp.candidateIndex !== null ? (cs?.checkpoints[cmp.candidateIndex] ?? null) : null,
            viewport: cs?.viewport ?? bs?.viewport ?? { width: 1280, height: 720 },
          };
        }),
    )
    .map((change, order) => ({ ...change, order }))
    .sort((x, y) => sevRank(y.cmp.severity) - sevRank(x.cmp.severity) || x.order - y.order);
  const previews: ReportPreview[] = [];
  const skipped: SkippedPreview[] = [];
  for (const { scenario, cmp, b, c, viewport } of changes) {
    const base = { scenario, checkpoint: cmp.label, severity: cmp.severity };
    if (!b?.frames.length || !c?.frames.length) {
      skipped.push({ ...base, reason: "no-frames" });
      continue;
    }
    const formats = [
      ...b.frames.map((f) => baseline.value.assets[f.asset]?.format),
      ...c.frames.map((f) => candidate.value.assets[f.asset]?.format),
    ];
    if (formats.some((f) => f === "jpeg")) {
      skipped.push({ ...base, reason: "jpeg-frames" });
      continue;
    }
    if (previews.length >= options.max) {
      skipped.push({ ...base, reason: "limit" });
      continue;
    }
    const rendered = await renderPreview(baseline, candidate, b, c, viewport, options);
    const file = `${PREVIEWS_DIR}/${String(previews.length + 1).padStart(2, "0")}-${slug(scenario)}-${slug(cmp.label)}.png`;
    await mkdir(dir, { recursive: true });
    await writeFile(join(outputDir, file), rendered.png);
    previews.push({
      ...base,
      file,
      time: peakDivergence(cmp, Math.max(b.window.end, c.window.end)),
      width: rendered.width,
      height: rendered.height,
      frames: rendered.frames,
      bytes: rendered.png.length,
    });
  }
  return { previews, skipped };
}
