import { describe, expect, it } from "vitest";
import { pixelMotionRecordSchema, type RawPixelTrack } from "@motionpr/core";
import { normalizePixelTrack, normalizePixels, pixelDiagnostics } from "../src/pixels.ts";

const W = 64;
const H = 36;

/** A white square of 10 px with its left edge at `x`, on black. */
function frame(x: number): Uint8Array {
  const luma = new Uint8Array(W * H).fill(10);
  for (let j = 12; j < 22; j++)
    for (let i = 0; i < W; i++) {
      const covered = Math.min(i + 1, x + 10) - Math.max(i, x);
      if (covered > 0) luma[j * W + i] = Math.round(10 + 230 * Math.min(1, covered));
    }
  return luma;
}

const element = {
  key: "test-id:scene",
  method: "test-id" as const,
  confidence: "high" as const,
  selector: '[data-testid="scene"]',
  tag: "canvas",
  warnings: [],
};

/** The square 2 px further in every frame, 16 ms apart, on a canvas shown at ten times the size. */
function track(over: Partial<RawPixelTrack> = {}, count = 11): RawPixelTrack {
  const luma = Array.from({ length: count }, (_, i) => frame(5 + 2 * i));
  return {
    kind: "canvas",
    context: "2d",
    element,
    size: { width: 640, height: 360 },
    grid: { width: W, height: H },
    scale: { x: 10, y: 10 },
    frames: luma.map((_, i) => ({ time: i * 16, until: i * 16 })),
    data: Buffer.concat(luma).toString("base64"),
    running: false,
    endless: false,
    blocked: null,
    notes: [],
    meta: {},
    ...over,
  };
}

describe("normalizePixelTrack", () => {
  it("turns frames into a path in CSS pixels", () => {
    const record = normalizePixelTrack(track());
    expect(pixelMotionRecordSchema.parse(record)).toEqual(record);
    expect(record).toMatchObject({
      id: "canvas:test-id:scene",
      kind: "canvas",
      context: "2d",
      clock: "window",
      grid: { width: W, height: H, scale: 10 },
      completeness: { status: "complete", reasons: [] },
    });
    const end = record.samples.at(-1)!;
    expect(end.time).toBe(160);
    expect(Math.abs(end.x - 200)).toBeLessThan(6);
    expect(Math.abs(end.y)).toBeLessThan(3);
    // The square is 100 px and went 200: both are within what changed, and little else is.
    expect(record.region!.width).toBeGreaterThanOrEqual(300);
    expect(record.region!.width).toBeLessThan(450);
    expect("data" in record).toBe(false);
  });

  it("measures each axis with its own scale: a stretched canvas", () => {
    const record = normalizePixelTrack(track({ scale: { x: 20, y: 5 } }));
    expect(Math.abs(record.samples.at(-1)!.x - 400)).toBeLessThan(12);
    expect(record.grid.scale).toBe(10);
  });

  it("starts where the rest before the movement ended", () => {
    const t = track();
    t.frames[0]!.until = 300;
    t.frames = t.frames.map((f, i) => (i ? { time: 300 + i * 16, until: 300 + i * 16 } : f));
    const { samples } = normalizePixelTrack(t);
    expect(samples).toHaveLength(11);
    expect(samples[0]!.time).toBe(300);
  });

  it("holds the position while a picture stood still, rather than drifting to the next", () => {
    const t = track();
    t.frames = t.frames.map((f, i) => (i > 5 ? { time: f.time + 400, until: f.time + 400 } : f));
    t.frames[5]!.until = 470;
    const { samples } = normalizePixelTrack(t);
    const held = samples.filter((s) => s.x === samples[5]!.x);
    expect(held.map((s) => s.time)).toEqual([80, 470]);
    expect(held[1]).toMatchObject({ coverage: 0, change: 0, travel: held[0]!.travel });
  });

  it("uses a video's own clock only when it is known for every frame", () => {
    const timed = track({ kind: "video", context: null });
    timed.frames = timed.frames.map((f, i) => ({ ...f, mediaTime: i * 40 }));
    const film = normalizePixelTrack(timed);
    expect(film).toMatchObject({ id: "video:test-id:scene", clock: "media" });
    expect(film.samples.at(-1)).toMatchObject({ time: 160, mediaTime: 400 });
    const again = { ...timed, frames: timed.frames.map((f) => ({ ...f })) };
    again.frames[10]!.mediaTime = 0;
    expect(normalizePixelTrack(again).clock).toBe("window");
    delete timed.frames[3]!.mediaTime;
    const partly = normalizePixelTrack(timed);
    expect(partly.clock).toBe("window");
    expect(partly.samples.every((s) => s.mediaTime === undefined)).toBe(true);
  });

  it("keeps a canvas that may not be read as metadata, without samples", () => {
    const record = normalizePixelTrack(
      track({ blocked: "its picture comes from another origin", data: "", frames: [] }),
    );
    expect(record.samples).toEqual([]);
    expect(record.region).toBeNull();
    expect(record.completeness).toEqual({
      status: "metadata-only",
      reasons: ["Not recorded: its picture comes from another origin."],
    });
    expect(pixelDiagnostics([record])).toMatchObject([
      { level: "warning", code: "PIXELS_NOT_READABLE" },
    ]);
  });

  it("marks what the agent noted as partial", () => {
    const record = normalizePixelTrack(track({ notes: ["Its bitmap changed size."] }));
    expect(record.completeness).toEqual({
      status: "partial",
      reasons: ["Its bitmap changed size."],
    });
  });

  it.each([
    ["cut off", (d: string) => Buffer.from(d, "base64").subarray(0, 64 * 36 * 4 + 7)],
    ["empty", () => Buffer.alloc(0)],
    ["not base64", () => Buffer.from("%%%", "utf8")],
  ])("drops frames that the data does not cover: %s", (name, damage) => {
    const t = track();
    t.data = name === "not base64" ? "%%%" : damage(t.data).toString("base64");
    const record = normalizePixelTrack(t);
    expect(record.samples).toHaveLength(name === "cut off" ? 4 : 0);
    expect(pixelMotionRecordSchema.safeParse(record).success).toBe(true);
  });
});

describe("normalizePixels", () => {
  it("orders records by element and keeps the ids of equal keys apart", () => {
    const other = track({ element: { ...element, key: "test-id:a" } });
    expect(normalizePixels([track(), other, track()]).map((r) => r.id)).toEqual([
      "canvas:test-id:a",
      "canvas:test-id:scene",
      "canvas:test-id:scene#2",
    ]);
  });

  it("says when a picture never rested", () => {
    expect(pixelDiagnostics(normalizePixels([track({ endless: true })]))).toMatchObject([
      { level: "info", code: "PIXELS_NEVER_REST" },
    ]);
    expect(pixelDiagnostics(normalizePixels([track()]))).toEqual([]);
  });
});
