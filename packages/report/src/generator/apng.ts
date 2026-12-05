/**
 * A small animated PNG (APNG) writer. Each frame is an opaque RGBA region of the canvas; pngjs
 * filters and compresses it as a PNG image, and its image data becomes the frame's `IDAT` (the
 * first frame, which is also what viewers without APNG support show) or `fdAT` chunks.
 */
import { PNG, type PackerOptions } from "pngjs";

export interface ApngFrame {
  /** Position of the region on the canvas. The first frame covers the whole canvas. */
  x: number;
  y: number;
  width: number;
  height: number;
  /** RGBA pixels of the region, row by row (`width * height * 4` bytes; alpha is ignored). */
  data: Buffer;
  /** How long the frame shows, in ms. */
  delay: number;
}

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]!) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, "latin1");
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

/** RGB (no alpha) at 8 bits: the frames are opaque screenshots. */
const PACKER: PackerOptions = {
  colorType: 2,
  inputColorType: 6,
  inputHasAlpha: true,
  bitDepth: 8,
  filterType: 4,
};

/** The compressed image data (concatenated `IDAT` contents) of one frame region. */
function imageData(frame: ApngFrame): Buffer {
  const png = PNG.sync.write(
    { width: frame.width, height: frame.height, data: frame.data } as PNG,
    PACKER,
  );
  const parts: Buffer[] = [];
  for (let at = SIGNATURE.length; at < png.length;) {
    const length = png.readUInt32BE(at);
    if (png.toString("latin1", at + 4, at + 8) === "IDAT")
      parts.push(png.subarray(at + 8, at + 8 + length));
    at += 12 + length;
  }
  return Buffer.concat(parts);
}

/** APNG delays are a fraction of a second in 16 bits: ms over 1000, at least 10 ms. */
function delayOf(ms: number): number {
  return Math.min(65_535, Math.max(10, Math.round(ms)));
}

/** Encodes frames into an APNG that loops forever. */
export function encodeApng(width: number, height: number, frames: readonly ApngFrame[]): Buffer {
  const first = frames[0];
  if (!first || first.x !== 0 || first.y !== 0 || first.width !== width || first.height !== height)
    throw new Error("The first APNG frame must cover the whole canvas.");
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // truecolour (RGB)
  const actl = Buffer.alloc(8);
  actl.writeUInt32BE(frames.length, 0);
  actl.writeUInt32BE(0, 4); // plays: 0 = forever
  const out = [SIGNATURE, chunk("IHDR", ihdr), chunk("acTL", actl)];
  let sequence = 0;
  frames.forEach((frame, i) => {
    if (
      frame.width < 1 ||
      frame.height < 1 ||
      frame.x < 0 ||
      frame.y < 0 ||
      frame.x + frame.width > width ||
      frame.y + frame.height > height ||
      frame.data.length !== frame.width * frame.height * 4
    )
      throw new Error(`APNG frame ${i} does not fit the ${width}×${height} canvas.`);
    const fctl = Buffer.alloc(26);
    fctl.writeUInt32BE(sequence++, 0);
    fctl.writeUInt32BE(frame.width, 4);
    fctl.writeUInt32BE(frame.height, 8);
    fctl.writeUInt32BE(frame.x, 12);
    fctl.writeUInt32BE(frame.y, 16);
    fctl.writeUInt16BE(delayOf(frame.delay), 20);
    fctl.writeUInt16BE(1000, 22);
    fctl[24] = 0; // dispose: none (the next frame draws over this one)
    fctl[25] = 0; // blend: source (replace the region)
    out.push(chunk("fcTL", fctl));
    const data = imageData(frame);
    if (i === 0) out.push(chunk("IDAT", data));
    else {
      const head = Buffer.alloc(4);
      head.writeUInt32BE(sequence++, 0);
      out.push(chunk("fdAT", Buffer.concat([head, data])));
    }
  });
  out.push(chunk("IEND", Buffer.alloc(0)));
  return Buffer.concat(out);
}
