/**
 * Turns what the agent saw of canvases and videos (small greyscale frames) into movement records:
 * the path of the picture, in CSS pixels, over the checkpoint window.
 */
import {
  type Diagnostic,
  type PixelMotionRecord,
  type PixelSample,
  type RawPixelTrack,
} from "@motionpr/core";
import { tracePath, type Frame } from "./flow.ts";

/**
 * A picture shown this long (ms) is a pause in the movement. Shorter is only the frame rate of
 * what drew it (a game at 30 fps, a video) below the screen's.
 */
const PAUSE_MS = 80;

const round = (n: number, digits = 2) => {
  const f = 10 ** digits;
  return Math.round(n * f) / f || 0;
};

/** The frames of a track; those the data does not cover are dropped (the page sent it). */
function framesOf(track: RawPixelTrack): Frame[] {
  const { width, height } = track.grid;
  const data = Buffer.from(track.data, "base64");
  const size = width * height;
  const out: Frame[] = [];
  for (let i = 0; i < track.frames.length && (i + 1) * size <= data.length; i++)
    out.push({ width, height, data: data.subarray(i * size, (i + 1) * size) });
  return out;
}

export function normalizePixelTrack(track: RawPixelTrack): PixelMotionRecord {
  const { element, scale } = track;
  const base = {
    id: `${track.kind}:${element.key}`,
    kind: track.kind,
    context: track.context,
    element,
    size: { width: round(track.size.width), height: round(track.size.height) },
    grid: { ...track.grid, scale: round(Math.sqrt(scale.x * scale.y), 3) },
    running: track.running,
    endless: track.endless,
    meta: { ...track.meta },
  };
  if (track.blocked)
    return {
      ...base,
      clock: "window",
      samples: [],
      region: null,
      completeness: { status: "metadata-only", reasons: [`Not recorded: ${track.blocked}.`] },
    };

  const frames = framesOf(track);
  const { points, box } = tracePath(frames);
  const mean = Math.sqrt(scale.x * scale.y);
  // A video's own clock says which moment of the film a picture is; the page's only when the
  // browser got round to showing it.
  // A video that started over, or was sent back, has no clock to time a whole movement by.
  const media =
    frames.length > 0 &&
    track.frames.every(
      (f, i) =>
        f.mediaTime !== undefined && (i === 0 || f.mediaTime >= track.frames[i - 1]!.mediaTime!),
    );
  const samples: PixelSample[] = [];
  points.forEach((p, i) => {
    const { time, until, mediaTime } = track.frames[i]!;
    const sample: PixelSample = {
      time: round(time),
      ...(media ? { mediaTime: round(mediaTime!) } : {}),
      x: round(p.x * scale.x),
      y: round(p.y * scale.y),
      travel: round(p.travel * mean),
      coverage: round(p.coverage, 4),
      change: round(p.change, 4),
    };
    // How long the picture rested before the first movement is no part of it.
    if (i > 0) samples.push(sample);
    // A picture that stayed was still until its last frame, not slowly on its way to the next.
    if (i === 0) samples.push({ ...sample, time: round(until) });
    else if (i < points.length - 1 && !media && until - time > PAUSE_MS)
      samples.push({ ...sample, time: round(until), coverage: 0, change: 0 });
  });
  const partial = track.notes.length > 0;
  return {
    ...base,
    clock: media ? "media" : "window",
    samples,
    region: box && {
      x: round(box.x * scale.x),
      y: round(box.y * scale.y),
      width: round(box.width * scale.x),
      height: round(box.height * scale.y),
    },
    completeness: partial
      ? { status: "partial", reasons: [...track.notes] }
      : { status: "complete", reasons: [] },
  };
}

/** Records, ordered by element; ids made unique when two elements share a key. */
export function normalizePixels(tracks: readonly RawPixelTrack[]): PixelMotionRecord[] {
  const used = new Map<string, number>();
  return tracks
    .map(normalizePixelTrack)
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((record) => {
      const n = (used.get(record.id) ?? 0) + 1;
      used.set(record.id, n);
      return n === 1 ? record : { ...record, id: `${record.id}#${n}` };
    });
}

export function pixelDiagnostics(
  records: readonly PixelMotionRecord[],
): Omit<Diagnostic, "scenario">[] {
  const out: Omit<Diagnostic, "scenario">[] = [];
  const blocked = records.filter((r) => r.completeness.status === "metadata-only");
  for (const reason of new Set(blocked.map((r) => r.completeness.reasons[0]!)))
    out.push({
      level: "warning",
      code: "PIXELS_NOT_READABLE",
      message: `The picture of ${blocked
        .filter((r) => r.completeness.reasons[0] === reason)
        .map((r) => r.element.key)
        .join(", ")} was not recorded: ${reason.replace(/^Not recorded: /, "")}`,
      hint: reason.includes("another origin")
        ? 'Serve the image or video with CORS headers and load it with crossorigin="anonymous", or from the page\'s own origin in tests.'
        : "Leave the element out with ignore.selectors, or capture it in another browser.",
    });
  const endless = records.filter((r) => r.endless);
  if (endless.length)
    out.push({
      level: "info",
      code: "PIXELS_NEVER_REST",
      message: `The picture of ${endless.map((r) => r.element.key).join(", ")} moved for the whole window (capture.maxWindow); its speed is compared, not its path.`,
      hint: "Leave it out with ignore.selectors, or pause it while the scenario runs.",
    });
  return out;
}
