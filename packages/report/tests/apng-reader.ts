/**
 * Test helper: reads an APNG back into its frames and the canvas after each one, decoding every
 * frame's image data with pngjs (as a standalone PNG of the frame's size).
 */
import { PNG } from "pngjs";

export interface ReadFrame {
  x: number;
  y: number;
  width: number;
  height: number;
  /** Delay in ms. */
  delay: number;
  dispose: number;
  blend: number;
  /** RGBA pixels of the region. */
  data: Buffer;
}

export interface ReadApng {
  width: number;
  height: number;
  plays: number;
  frames: ReadFrame[];
  /** The canvas (RGBA) after each frame. */
  canvases: Buffer[];
  /** Sequence numbers of fcTL and fdAT chunks, in file order. */
  sequence: number[];
  /** Chunk types in file order. */
  chunks: string[];
}

function chunk(type: string, data: Buffer): Buffer {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, "latin1");
  data.copy(out, 8);
  // pngjs checks CRCs.
  out.writeUInt32BE(crc(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

let table: Uint32Array | null = null;
function crc(bytes: Uint8Array): number {
  if (!table) {
    table = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      table[n] = c >>> 0;
    }
  }
  let c = 0xffffffff;
  for (const b of bytes) c = table[(c ^ b) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function decodeRegion(ihdr: Buffer, width: number, height: number, data: Buffer): Buffer {
  const head = Buffer.from(ihdr);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", head),
    chunk("IDAT", data),
    chunk("IEND", Buffer.alloc(0)),
  ]);
  return PNG.sync.read(png).data;
}

export function readApng(file: Buffer): ReadApng {
  let ihdr: Buffer | null = null;
  let plays = -1;
  const frames: ReadFrame[] = [];
  const sequence: number[] = [];
  const chunks: string[] = [];
  let pending: Omit<ReadFrame, "data"> | null = null;
  let parts: Buffer[] = [];
  const flush = () => {
    if (!pending) return;
    frames.push({
      ...pending,
      data: decodeRegion(ihdr!, pending.width, pending.height, Buffer.concat(parts)),
    });
    pending = null;
    parts = [];
  };
  for (let at = 8; at < file.length;) {
    const length = file.readUInt32BE(at);
    const type = file.toString("latin1", at + 4, at + 8);
    const data = file.subarray(at + 8, at + 8 + length);
    chunks.push(type);
    if (crc(file.subarray(at + 4, at + 8 + length)) !== file.readUInt32BE(at + 8 + length))
      throw new Error(`Bad CRC in ${type}`);
    if (type === "IHDR") ihdr = Buffer.from(data);
    else if (type === "acTL") plays = data.readUInt32BE(4);
    else if (type === "fcTL") {
      flush();
      sequence.push(data.readUInt32BE(0));
      pending = {
        width: data.readUInt32BE(4),
        height: data.readUInt32BE(8),
        x: data.readUInt32BE(12),
        y: data.readUInt32BE(16),
        delay: (data.readUInt16BE(20) * 1000) / (data.readUInt16BE(22) || 100),
        dispose: data[24]!,
        blend: data[25]!,
      };
    } else if (type === "IDAT") parts.push(data);
    else if (type === "fdAT") {
      sequence.push(data.readUInt32BE(0));
      parts.push(data.subarray(4));
    }
    at += 12 + length;
  }
  flush();
  const width = ihdr!.readUInt32BE(0);
  const height = ihdr!.readUInt32BE(4);
  const canvas = Buffer.alloc(width * height * 4);
  const canvases = frames.map((f) => {
    for (let y = 0; y < f.height; y++)
      f.data.copy(canvas, ((f.y + y) * width + f.x) * 4, y * f.width * 4, (y + 1) * f.width * 4);
    return Buffer.from(canvas);
  });
  return { width, height, plays, frames, canvases, sequence, chunks };
}
