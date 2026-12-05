/**
 * Reading filmstrip frames for the animated previews. Screenshots are 8-bit RGB or RGBA PNGs
 * without interlacing: those are read here (native inflate, rows unfiltered only as far as the
 * preview needs them, no conversion to RGBA); anything else goes through pngjs.
 */
import { inflateSync } from "node:zlib";
import { PNG } from "pngjs";

/** Pixels row by row, `channels` bytes each (3: RGB, 4: RGBA). */
export interface Raster {
  width: number;
  height: number;
  channels: number;
  data: Uint8Array;
}

const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/**
 * Reverses the PNG row filters of the first `rows` rows into `out` (`stride` bytes a row). The
 * first row and each row's first pixel have no row above or pixel to the left (zero); they are
 * handled apart so the inner loops stay branch-free.
 */
function unfilter(raw: Uint8Array, out: Uint8Array, rows: number, stride: number, bpp: number) {
  for (let y = 0; y < rows; y++) {
    const filter = raw[y * (stride + 1)]!;
    const src = y * (stride + 1) + 1;
    const row = y * stride;
    const up = row - stride;
    const top = y === 0;
    if (filter === 0 || (filter === 2 && top)) {
      out.set(raw.subarray(src, src + stride), row);
    } else if (filter === 1 || (filter === 4 && top)) {
      // Sub; Paeth without a row above predicts from the left pixel alone.
      for (let i = 0; i < bpp; i++) out[row + i] = raw[src + i]!;
      for (let i = bpp; i < stride; i++)
        out[row + i] = (raw[src + i]! + out[row + i - bpp]!) & 0xff;
    } else if (filter === 2) {
      for (let i = 0; i < stride; i++) out[row + i] = (raw[src + i]! + out[up + i]!) & 0xff;
    } else if (filter === 3) {
      if (top) {
        for (let i = 0; i < bpp; i++) out[row + i] = raw[src + i]!;
        for (let i = bpp; i < stride; i++)
          out[row + i] = (raw[src + i]! + (out[row + i - bpp]! >> 1)) & 0xff;
      } else {
        for (let i = 0; i < bpp; i++) out[row + i] = (raw[src + i]! + (out[up + i]! >> 1)) & 0xff;
        for (let i = bpp; i < stride; i++)
          out[row + i] = (raw[src + i]! + ((out[row + i - bpp]! + out[up + i]!) >> 1)) & 0xff;
      }
    } else if (filter === 4) {
      // Paeth: the first pixel's predictor is the pixel above.
      for (let i = 0; i < bpp; i++) out[row + i] = (raw[src + i]! + out[up + i]!) & 0xff;
      for (let i = bpp; i < stride; i++) {
        const a = out[row + i - bpp]!;
        const b = out[up + i]!;
        const c = out[up + i - bpp]!;
        const pa = b > c ? b - c : c - b;
        const pb = a > c ? a - c : c - a;
        const d = a + b - c - c;
        const pc = d < 0 ? -d : d;
        out[row + i] = (raw[src + i]! + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c)) & 0xff;
      }
    } else throw new Error(`Invalid PNG filter type ${filter}.`);
  }
}

/**
 * Decodes a PNG. `rows` limits the rows read (from the top): a preview that shows the upper part
 * of a frame does not unfilter the rest. Rows past it are left zero.
 */
export function decodePng(buffer: Buffer, rows = Infinity): Raster {
  if (buffer.length < 8 || SIGNATURE.some((b, i) => buffer[i] !== b))
    throw new Error("Not a PNG file.");
  let width = 0;
  let height = 0;
  let fast = false;
  let channels = 0;
  const idat: Buffer[] = [];
  for (let at = 8; at + 8 <= buffer.length;) {
    const length = buffer.readUInt32BE(at);
    const type = buffer.toString("latin1", at + 4, at + 8);
    const data = buffer.subarray(at + 8, at + 8 + length);
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      const [depth, colour, , , interlace] = [data[8], data[9], data[10], data[11], data[12]];
      channels = colour === 2 ? 3 : colour === 6 ? 4 : 0;
      fast = depth === 8 && channels > 0 && interlace === 0;
    } else if (type === "IDAT") idat.push(data);
    else if (type === "IEND") break;
    at += 12 + length;
  }
  if (!fast) {
    const png = PNG.sync.read(buffer);
    return { width: png.width, height: png.height, channels: 4, data: png.data };
  }
  const stride = width * channels;
  const raw = inflateSync(Buffer.concat(idat));
  if (raw.length < height * (stride + 1)) throw new Error("Truncated PNG image data.");
  const data = new Uint8Array(height * stride);
  unfilter(raw, data, Math.max(0, Math.min(height, rows)), stride, channels);
  return { width, height, channels, data };
}
