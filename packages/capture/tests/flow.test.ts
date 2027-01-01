import { describe, expect, it } from "vitest";
import { flowBetween, prepare, tracePath, type Frame } from "../src/flow.ts";

const W = 128;
const H = 72;

type Scene = (x: number, y: number) => number;

/** A frame of a scene, each pixel averaged over 4×4 points as a browser scales pictures down. */
function render(scene: Scene): Frame {
  const data = new Uint8Array(W * H);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      let sum = 0;
      for (let j = 0; j < 4; j++)
        for (let i = 0; i < 4; i++) sum += scene(x + (i + 0.5) / 4, y + (j + 0.5) / 4);
      data[y * W + x] = Math.round(sum / 16);
    }
  return { width: W, height: H, data };
}

/** Values 0..1 that look random but are the same on every machine (Park–Miller). */
const grid = (() => {
  const out = new Float32Array(300 * 300);
  let seed = 7;
  for (let i = 0; i < out.length; i++) out[i] = (seed = (seed * 16807) % 2147483647) / 2147483647;
  return out;
})();
function smoothNoise(x: number, y: number): number {
  const a = Math.floor(x);
  const b = Math.floor(y);
  const u = x - a;
  const v = y - b;
  const at = (i: number, j: number) => grid[((j + 600) % 300) * 300 + ((i + 600) % 300)]!;
  return (
    (at(a, b) * (1 - u) + at(a + 1, b) * u) * (1 - v) +
    (at(a, b + 1) * (1 - u) + at(a + 1, b + 1) * u) * v
  );
}
/** A photograph-like texture. */
const photo: Scene = (x, y) =>
  40 + 170 * (0.6 * smoothNoise(x / 7, y / 7) + 0.4 * smoothNoise(x / 3 + 40, y / 3));
const grey: Scene = () => 128;

const square =
  (cx: number, cy: number, r: number, behind: Scene = grey, surface: Scene = () => 230): Scene =>
  (x, y) =>
    Math.abs(x - cx) < r && Math.abs(y - cy) < r ? surface(x - cx, y - cy) : behind(x, y);

const eased = (t: number) => (t < 0.5 ? 2 * t * t : 1 - 2 * (1 - t) * (1 - t));

/** The path of a scene over `n` frames of an eased movement, progress 0..1. */
function path(scene: (p: number) => Scene, n = 24) {
  const frames = Array.from({ length: n + 1 }, (_, i) => render(scene(eased(i / n))));
  const { points, box } = tracePath(frames);
  return { points, box, end: points.at(-1)!, change: points.reduce((s, p) => s + p.change, 0) };
}

describe("flowBetween", () => {
  const moved = (dx: number, dy: number) =>
    flowBetween(prepare(render(photo)), prepare(render((x, y) => photo(x - dx, y - dy))));

  it.each([
    [0.3, 0],
    [1, -2],
    [-7.5, 3.25],
    [14, 9],
  ])("measures a shift of %d, %d to a tenth of a pixel", (dx, dy) => {
    const flow = moved(dx, dy);
    expect(Math.abs(flow.dx - dx)).toBeLessThan(0.1);
    expect(Math.abs(flow.dy - dy)).toBeLessThan(0.1);
    expect(flow.spread).toBeLessThan(0.15);
    // Most of the photograph changes visibly, once it moved by more than a fraction of a pixel.
    if (Math.hypot(dx, dy) > 1) expect(flow.coverage).toBeGreaterThan(0.6);
  });

  it("says nothing moved between two equal frames", () => {
    const frame = prepare(render(photo));
    expect(flowBetween(frame, frame)).toEqual({
      dx: 0,
      dy: 0,
      spread: 0,
      coverage: 0,
      change: 0,
      box: null,
    });
  });

  it("is the same on every run", () => {
    expect(moved(4, 2)).toEqual(moved(4, 2));
  });
});

describe("tracePath", () => {
  it.each<[string, (p: number) => Scene, number, number]>([
    ["a square on a plain background", (p) => square(25 + 60 * p, 36, 10), 60, 0],
    ["a square going down and right", (p) => square(25 + 40 * p, 20 + 30 * p, 10), 40, 30],
    ["a square over a photograph", (p) => square(25 + 60 * p, 36, 10, photo), 60, 0],
    [
      "a photograph over a photograph",
      (p) => square(25 + 60 * p, 36, 14, photo, (x, y) => photo(x + 70, y + 50)),
      60,
      0,
    ],
    ["a dot of four pixels", (p) => square(25 + 60 * p, 36, 2), 60, 0],
    ["a camera moving over a photograph", (p) => (x, y) => photo(x + 40 * p, y), -40, 0],
  ])("follows %s", (_name, scene, x, y) => {
    const { end } = path(scene);
    const distance = Math.hypot(x, y);
    expect(Math.hypot(end.x - x, end.y - y)).toBeLessThan(distance * 0.04);
    expect(Math.abs(end.travel - distance)).toBeLessThan(distance * 0.05);
  });

  it("follows the easing, not only the distance", () => {
    const { points } = path((p) => square(25 + 60 * p, 36, 10));
    for (const i of [6, 12, 18])
      expect(Math.abs(points[i]!.travel - 60 * eased(i / 24))).toBeLessThan(2);
  });

  it("follows something fast: a sixth of the picture per frame", () => {
    const { end } = path((p) => square(15 + 90 * p, 36, 6), 8);
    expect(Math.abs(end.x - 90)).toBeLessThan(5);
  });

  it("adds up movement far below a pixel per frame", () => {
    const { end } = path((p) => (x, y) => photo(x + 2 * p, y), 40);
    expect(Math.abs(end.x + 2)).toBeLessThan(0.2);
  });

  it("counts the way there and back as travelled, not as displacement", () => {
    const { end } = path((p) => square(30 + 40 * Math.sin(p * Math.PI), 36, 10));
    expect(Math.abs(end.x)).toBeLessThan(2);
    expect(Math.abs(end.travel - 80)).toBeLessThan(6);
  });

  it("measures turning and growing as travel without a direction", () => {
    const turning = path((p) => (x, y) => {
      const a = (-p * Math.PI) / 2;
      const u = (x - 64) * Math.cos(a) - (y - 36) * Math.sin(a);
      const v = (x - 64) * Math.sin(a) + (y - 36) * Math.cos(a);
      return Math.abs(u) < 16 && Math.abs(v) < 16 ? (u > 0 ? 220 : 170) : 40;
    });
    expect(turning.end.travel).toBeGreaterThan(12);
    expect(Math.hypot(turning.end.x, turning.end.y)).toBeLessThan(turning.end.travel * 0.3);
    const growing = path((p) => square(64, 36, 8 + 8 * p));
    expect(growing.end.travel).toBeGreaterThan(4);
    // Less than the three pixels from which the comparison speaks of a direction.
    expect(Math.hypot(growing.end.x, growing.end.y)).toBeLessThan(2);
  });

  it.each<[string, (p: number) => Scene]>([
    [
      "a square fading in",
      (p) =>
        square(
          64,
          36,
          14,
          () => 60,
          () => 60 + 160 * p,
        ),
    ],
    ["a background changing colour", (p) => () => 20 + 200 * p],
    [
      "a photograph fading in",
      (p) =>
        square(
          64,
          36,
          14,
          () => 60,
          (x, y) => 60 + (photo(x, y) - 60) * p,
        ),
    ],
    [
      "one photograph fading into another",
      (p) => (x, y) => photo(x, y) * (1 - p) + photo(x + 55, y + 33) * p,
    ],
    [
      "a cut from one photograph to another",
      (p) => (p < 0.5 ? photo : (x, y) => photo(x + 55, y + 33)),
    ],
  ])("sees change but no movement in %s", (_name, scene) => {
    const { end, change, box } = path(scene);
    expect(end.travel).toBeLessThan(1.5);
    expect(change).toBeGreaterThan(0.01);
    expect(box).not.toBeNull();
  });

  it("does not take compression noise for anything", () => {
    const frames = Array.from({ length: 12 }, (_, k) =>
      render((x, y) => 120 + 5 * (smoothNoise(x * 3 + k * 31, y * 3) - 0.5)),
    );
    const { points, box } = tracePath(frames);
    expect(points.at(-1)).toMatchObject({ x: 0, y: 0, travel: 0 });
    expect(box).toBeNull();
  });

  it("bounds what changed", () => {
    const { box } = path((p) => square(25 + 60 * p, 36, 10));
    expect(box!.x).toBeLessThanOrEqual(15);
    expect(box!.x + box!.width).toBeGreaterThanOrEqual(95);
    expect(box!.y).toBeGreaterThan(8);
    expect(box!.y + box!.height).toBeLessThan(64);
  });

  it("handles no frame, one frame and frames too small to match", () => {
    expect(tracePath([])).toEqual({ points: [], box: null });
    expect(tracePath([render(grey)])).toEqual({
      points: [{ x: 0, y: 0, travel: 0, coverage: 0, change: 0 }],
      box: null,
    });
    const dot = (v: number): Frame => ({
      width: 12,
      height: 12,
      data: new Uint8Array(144).fill(v),
    });
    const { points } = tracePath([dot(0), dot(255), dot(0)]);
    expect(points).toHaveLength(3);
    expect(points.at(-1)!.travel).toBe(0);
  });
});
