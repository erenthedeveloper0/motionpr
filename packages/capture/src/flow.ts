/**
 * Optical flow between two small greyscale frames: how the picture as a whole moved, without
 * knowing what drew it. Pure arithmetic on typed arrays, so the same frames give the same numbers
 * on every machine.
 *
 * Each changed block of the first frame is looked up in the second (block matching, then a
 * Lucas–Kanade refinement to a fraction of a pixel). A block that only shows an edge says how far
 * the edge moved across itself and nothing about movement along it (the aperture problem), so the
 * blocks are not averaged: the region's movement is the least-squares translation that fits what
 * each block could see, weighted by its gradients. What a translation leaves over (rotation, zoom,
 * parts moving apart) is the `spread`.
 */

export interface Frame {
  width: number;
  height: number;
  /** Luma 0..255, row by row. */
  data: Uint8Array;
}

export interface Flow {
  /** Translation of the moving region, in frame pixels. */
  dx: number;
  dy: number;
  /** Root-mean-square movement beyond that translation (rotation, zoom, parts moving apart). */
  spread: number;
  /** Share of the frame (0..1) covered by blocks that moved. */
  coverage: number;
  /** Mean absolute luma difference of the whole frame, 0..1. */
  change: number;
  /** Bounds of the blocks that changed, in frame pixels; null when none did. */
  box: { x: number; y: number; width: number; height: number } | null;
}

/** Block side and the distance between blocks (they overlap by half). */
const BLOCK = 12;
const STRIDE = 6;
/** Furthest a block is looked for, in pixels: about a sixth of a 128 px frame between two. */
const REACH = 22;
/** Luma steps below this are noise: dithering, video compression, 8-bit rounding. */
export const NOISE = 8;
/** A block moved when its match leaves at most this share of the (squared) difference. */
const UNEXPLAINED = 0.25;
/** A shift from a neighbour that leaves at most this share is the block's own. */
const CERTAIN = 0.02;
/** How far (pixels) a block's way there and its way back may differ. */
const AGREEMENT = 0.7;
/** Movement below this (pixels) is not told from noise. */
const MIN_SHIFT = 0.04;

interface Plane {
  w: number;
  h: number;
  p: Float32Array;
}

/** A frame prepared for matching: lightly smoothed, and the same at half size. */
export interface Prepared {
  raw: Frame;
  full: Plane;
  half: Plane;
}

/** 3×3 binomial smoothing: keeps gradients usable where the picture was scaled down. */
function smooth(frame: Frame): Plane {
  const { width: w, height: h, data } = frame;
  const tmp = new Float32Array(w * h);
  const p = new Float32Array(w * h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      tmp[i] = (data[x > 0 ? i - 1 : i]! + 2 * data[i]! + data[x < w - 1 ? i + 1 : i]!) / 4;
    }
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      p[i] = (tmp[y > 0 ? i - w : i]! + 2 * tmp[i]! + tmp[y < h - 1 ? i + w : i]!) / 4;
    }
  return { w, h, p };
}

function halve(a: Plane): Plane {
  const w = a.w >> 1;
  const h = a.h >> 1;
  const p = new Float32Array(w * h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = 2 * y * a.w + 2 * x;
      p[y * w + x] = (a.p[i]! + a.p[i + 1]! + a.p[i + a.w]! + a.p[i + a.w + 1]!) / 4;
    }
  return { w, h, p };
}

export function prepare(frame: Frame): Prepared {
  const full = smooth(frame);
  return { raw: frame, full, half: halve(full) };
}

/** Sum of absolute differences of a block at an integer shift; stops once it exceeds `limit`. */
function sad(
  a: Plane,
  b: Plane,
  x: number,
  y: number,
  size: number,
  dx: number,
  dy: number,
  limit: number,
): number {
  let sum = 0;
  for (let j = 0; j < size; j++) {
    let ia = (y + j) * a.w + x;
    let ib = (y + j + dy) * b.w + x + dx;
    for (let i = 0; i < size; i++) sum += Math.abs(a.p[ia++]! - b.p[ib++]!);
    if (sum >= limit) return sum;
  }
  return sum;
}

function bilinear(a: Plane, x: number, y: number): number {
  const cx = Math.min(Math.max(x, 0), a.w - 1.001);
  const cy = Math.min(Math.max(y, 0), a.h - 1.001);
  const x0 = Math.floor(cx);
  const y0 = Math.floor(cy);
  const fx = cx - x0;
  const fy = cy - y0;
  const i = y0 * a.w + x0;
  return (
    (a.p[i]! * (1 - fx) + a.p[i + 1]! * fx) * (1 - fy) +
    (a.p[i + a.w]! * (1 - fx) + a.p[i + a.w + 1]! * fx) * fy
  );
}

/** What one block saw: its shift, and how much its gradients constrain each direction. */
interface Seen {
  dx: number;
  dy: number;
  gxx: number;
  gxy: number;
  gyy: number;
}

const STILL = { dx: 0, dy: 0 };

/** How many of the best matches are refined: in a repeating texture the first is often wrong. */
const CANDIDATES = 4;

/**
 * The best shifts at half size, at least two pixels apart. Searched in rings outwards from no
 * shift, with a small cost for distance: of two equal matches the nearer wins.
 */
function candidates(a: Plane, b: Plane, x: number, y: number): { dx: number; dy: number }[] {
  const size = BLOCK >> 1;
  const reach = REACH >> 1;
  const best: { dx: number; dy: number; cost: number }[] = [];
  let limit = Number.POSITIVE_INFINITY;
  for (let r = 0; r <= reach; r++) {
    const penalty = r * 0.25 * size;
    if (penalty >= limit) break;
    for (let dy = -r; dy <= r; dy++) {
      const edge = Math.abs(dy) === r;
      for (let dx = -r; dx <= r; dx += edge || r === 0 ? 1 : 2 * r) {
        if (x + dx < 0 || y + dy < 0 || x + dx + size > b.w || y + dy + size > b.h) continue;
        const cost = sad(a, b, x, y, size, dx, dy, limit - penalty) + penalty;
        if (cost >= limit) continue;
        const near = best.findIndex((c) => Math.abs(c.dx - dx) < 2 && Math.abs(c.dy - dy) < 2);
        if (near >= 0) {
          if (best[near]!.cost <= cost) continue;
          best.splice(near, 1);
        }
        best.push({ dx, dy, cost });
        best.sort((p, q) => p.cost - q.cost);
        if (best.length > CANDIDATES) best.pop();
        if (best.length === CANDIDATES) limit = best[CANDIDATES - 1]!.cost;
      }
    }
  }
  return best;
}

/** A shift to try before searching: what a neighbouring block, or the picture so far, did. */
interface Shift {
  dx: number;
  dy: number;
}

/**
 * Finds a block in the other frame; null when it is nowhere, when it is too flat to tell, or
 * when a change of brightness in place explains the difference as well as a shift (a fade).
 */
function locate(
  a: Prepared,
  b: Prepared,
  x: number,
  y: number,
  hints: readonly Shift[],
): Seen | null {
  const A = a.full;
  const B = b.full;
  const count = BLOCK * BLOCK;
  const gx = new Float32Array(count);
  const gy = new Float32Array(count);
  let gxx = 0;
  let gxy = 0;
  let gyy = 0;
  let sa = 0;
  let sb = 0;
  let saa = 0;
  let sab = 0;
  let sbb = 0;
  for (let j = 0, n = 0; j < BLOCK; j++)
    for (let i = 0; i < BLOCK; i++, n++) {
      const px = x + i;
      const py = y + j;
      const at = py * A.w + px;
      const ix = (A.p[px < A.w - 1 ? at + 1 : at]! - A.p[px > 0 ? at - 1 : at]!) / 2;
      const iy = (A.p[py < A.h - 1 ? at + A.w : at]! - A.p[py > 0 ? at - A.w : at]!) / 2;
      gx[n] = ix;
      gy[n] = iy;
      gxx += ix * ix;
      gxy += ix * iy;
      gyy += iy * iy;
      const pa = A.p[at]!;
      const pb = B.p[at]!;
      sa += pa;
      sb += pb;
      saa += pa * pa;
      sab += pa * pb;
      sbb += pb * pb;
    }
  const energy = gxx + gyy;
  if (energy < count * 0.5) return null;
  // What of the block is not in the same place of the other frame, at any brightness or contrast.
  const vb = sbb - (sb * sb) / count;
  const vab = sab - (sa * sb) / count;
  const inPlace = Math.max(0, saa - (sa * sa) / count - (vb > 0 ? (vab * vab) / vb : 0));

  // Damped along edges: a direction the gradients do not constrain stays where matching put it.
  const damp = energy * 0.02;
  const det = (gxx + damp) * (gyy + damp) - gxy * gxy;
  const error = (dx: number, dy: number): { sum: number; ex: number; ey: number } => {
    let sum = 0;
    let ex = 0;
    let ey = 0;
    for (let j = 0, n = 0; j < BLOCK; j++)
      for (let i = 0; i < BLOCK; i++, n++) {
        const e = A.p[(y + j) * A.w + x + i]! - bilinear(B, x + i + dx, y + j + dy);
        sum += e * e;
        ex += e * gx[n]!;
        ey += e * gy[n]!;
      }
    return { sum, ex, ey };
  };
  let found: { dx: number; dy: number; cost: number; left: number } | null = null;
  const refine = (from: Shift) => {
    let { dx, dy } = from;
    let e = error(dx, dy);
    for (let step = 0; step < 8; step++) {
      let ux = ((gyy + damp) * e.ex - gxy * e.ey) / det;
      let uy = ((gxx + damp) * e.ey - gxy * e.ex) / det;
      const length = Math.hypot(ux, uy);
      if (!(length > 0.005)) break;
      if (length > 1) {
        ux /= length;
        uy /= length;
      }
      const next = error(dx + ux, dy + uy);
      if (next.sum >= e.sum) break;
      dx += ux;
      dy += uy;
      e = next;
    }
    const cost = e.sum + Math.hypot(dx, dy) * 0.02 * energy;
    if (!found || cost < found.cost) found = { dx, dy, cost, left: e.sum };
    return e.sum <= inPlace * CERTAIN;
  };
  // A neighbour's shift that fits this block too needs no search: pictures move in one piece more
  // often than not, and in a repeating texture a search could find the wrong repetition.
  if (!hints.some(refine))
    for (const c of candidates(a.half, b.half, x >> 1, y >> 1))
      refine({ dx: c.dx * 2, dy: c.dy * 2 });
  found = found as { dx: number; dy: number; cost: number; left: number } | null;
  if (!found || found.left > inPlace * UNEXPLAINED) return null;
  const { dx, dy } = found;
  return { dx, dy, gxx: gxx / energy, gxy: gxy / energy, gyy: gyy / energy };
}

/**
 * Whether a block found in the other frame leads back to where it came from. Background that the
 * moving thing covers or uncovers is in one frame only: what it resembles in the other one
 * resembles something else again.
 */
function leadsBack(a: Prepared, b: Prepared, x: number, y: number, s: Seen): boolean {
  const mx = Math.min(Math.max(Math.round(x + s.dx), 0), b.full.w - BLOCK);
  const my = Math.min(Math.max(Math.round(y + s.dy), 0), b.full.h - BLOCK);
  const back = locate(b, a, mx, my, [STILL]);
  if (!back) return false;
  const ex = s.dx + back.dx;
  const ey = s.dy + back.dy;
  // Only across edges: along one, neither direction could tell.
  return s.gxx * ex * ex + 2 * s.gxy * ex * ey + s.gyy * ey * ey < AGREEMENT * AGREEMENT;
}

/** How `b` differs from `a`: the movement of its changed region, and how much changed at all. */
export function flowBetween(a: Prepared, b: Prepared, expected: Shift = STILL): Flow {
  const { width: w, height: h, data: da } = a.raw;
  const db = b.raw.data;
  let total = 0;
  for (let i = 0; i < da.length; i++) total += Math.abs(da[i]! - db[i]!);
  const change = total / (da.length * 255);
  const none: Flow = { dx: 0, dy: 0, spread: 0, coverage: 0, change, box: null };
  if (!total || w < BLOCK || h < BLOCK) return none;

  const seen: Seen[] = [];
  const moved = new Uint8Array(w * h);
  let changedBlocks = 0;
  let x0 = w;
  let y0 = h;
  let x1 = 0;
  let y1 = 0;
  const starts = (size: number) => {
    const out: number[] = [];
    for (let at = 0; at + BLOCK <= size; at += STRIDE) out.push(at);
    if (out.at(-1)! + BLOCK < size) out.push(size - BLOCK);
    return out;
  };
  const columns = starts(w);
  let neighbour = expected;
  for (const y of starts(h))
    for (const x of columns) {
      let changed = 0;
      for (let j = 0; j < BLOCK; j++)
        for (let i = (y + j) * w + x, end = i + BLOCK; i < end; i++)
          if (Math.abs(da[i]! - db[i]!) >= NOISE) changed++;
      if (changed < 2) continue;
      changedBlocks++;
      x0 = Math.min(x0, x);
      y0 = Math.min(y0, y);
      x1 = Math.max(x1, x + BLOCK);
      y1 = Math.max(y1, y + BLOCK);
      const s = locate(a, b, x, y, [neighbour, expected, STILL]);
      if (!s || !leadsBack(a, b, x, y, s)) continue;
      neighbour = s;
      seen.push(s);
      for (let j = 0; j < BLOCK; j++) moved.fill(1, (y + j) * w + x, (y + j) * w + x + BLOCK);
    }
  if (x1 === 0) return none;
  const box = { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
  // A few chance matches among many changed blocks: a cut to another picture, not movement.
  if (seen.length < changedBlocks * 0.15 || !seen.length) return { ...none, box };

  // Least squares: (ΣG) d = Σ(G dᵢ). Slightly damped, for a region with edges in one direction.
  let gxx = 0;
  let gxy = 0;
  let gyy = 0;
  let rx = 0;
  let ry = 0;
  for (const s of seen) {
    gxx += s.gxx;
    gxy += s.gxy;
    gyy += s.gyy;
    rx += s.gxx * s.dx + s.gxy * s.dy;
    ry += s.gxy * s.dx + s.gyy * s.dy;
  }
  const damp = (gxx + gyy) * 1e-3;
  const det = (gxx + damp) * (gyy + damp) - gxy * gxy;
  const dx = ((gyy + damp) * rx - gxy * ry) / det;
  const dy = ((gxx + damp) * ry - gxy * rx) / det;
  // Per axis, each weighted by the blocks that could see it.
  let restX = 0;
  let restY = 0;
  for (const s of seen) {
    restX += s.gxx * (s.dx - dx) ** 2;
    restY += s.gyy * (s.dy - dy) ** 2;
  }
  const spread = Math.sqrt(restX / (gxx + damp) + restY / (gyy + damp));
  const still = Math.hypot(dx, dy) < MIN_SHIFT && spread < MIN_SHIFT;
  let covered = 0;
  for (const m of moved) covered += m;
  return still ? { ...none, box } : { dx, dy, spread, coverage: covered / (w * h), change, box };
}

/** The picture's movement at one frame, accumulated from the first. In frame pixels. */
export interface PathPoint {
  x: number;
  y: number;
  /** Distance moved so far, whatever the direction (rotation and zoom included). */
  travel: number;
  /** Share of the frame that moved since the previous point. */
  coverage: number;
  /** Mean luma change since the previous point, 0..1. */
  change: number;
}

/** Past this movement (pixels) from the frame it is measured against, the next one is used. */
const KEEP = 2.5;
/** After this many frames that changed without moving (a cut, a fade), start from the last one. */
const LOST = 8;

/**
 * The path of a picture over its frames. Every frame is measured against an earlier one that is
 * kept until the picture has moved a few pixels from it, not against its predecessor: slow
 * movement is a fraction of a pixel per frame, and its rounding errors would add up.
 */
export function tracePath(frames: readonly Frame[]): {
  points: PathPoint[];
  box: Flow["box"];
} {
  const points: PathPoint[] = [];
  const first = frames[0];
  if (!first) return { points, box: null };
  points.push({ x: 0, y: 0, travel: 0, coverage: 0, change: 0 });
  let reference = prepare(first);
  let previous = reference;
  /** The path at the reference frame. */
  let at = points[0]!;
  let box: Flow["box"] = null;
  const extend = (b: Flow["box"]) => {
    if (!b) return;
    if (!box) box = { ...b };
    else {
      const right = Math.max(box.x + box.width, b.x + b.width);
      const bottom = Math.max(box.y + box.height, b.y + b.height);
      box.x = Math.min(box.x, b.x);
      box.y = Math.min(box.y, b.y);
      box.width = right - box.x;
      box.height = bottom - box.y;
    }
  };
  const amount = (f: Flow) => Math.hypot(f.dx, f.dy, f.spread);
  /** Frames in a row whose changes could not be followed from the reference. */
  let lost = 0;
  for (let k = 1; k < frames.length; k++) {
    const current = prepare(frames[k]!);
    const last = points[k - 1]!;
    let flow = flowBetween(reference, current, { dx: last.x - at.x, dy: last.y - at.y });
    // Turned round, or no longer recognisable from the kept frame: measure from the previous one.
    if (reference !== previous && amount(flow) < last.travel - at.travel + 0.02) {
      const since = flowBetween(previous, current);
      if (amount(since) > 0 || last.travel > at.travel) {
        reference = previous;
        at = last;
        flow = since;
      }
    }
    const step = amount(flow);
    extend(flow.box);
    points.push({
      x: at.x + flow.dx,
      y: at.y + flow.dy,
      travel: at.travel + step,
      coverage: flow.coverage,
      change: meanChange(frames[k - 1]!, frames[k]!),
    });
    previous = current;
    lost = step === 0 && flow.box ? lost + 1 : 0;
    if (step >= KEEP || lost >= LOST) {
      reference = current;
      at = points[k]!;
      lost = 0;
    }
  }
  return { points, box };
}

function meanChange(a: Frame, b: Frame): number {
  let total = 0;
  for (let i = 0; i < a.data.length; i++) total += Math.abs(a.data[i]! - b.data[i]!);
  return total / (a.data.length * 255);
}
