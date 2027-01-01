/**
 * Records what moves inside `<canvas>` and `<video>` elements, where no animation exists that an
 * engine could report: a small greyscale copy of each visible one, every frame its picture
 * changes. Node derives the movement from these frames (`flow.ts`); they are not stored.
 *
 * Like scroll motion this is observed live and never replayed. The page is only read: nothing is
 * drawn into its canvases, and no option of its contexts is changed.
 *
 * When a frame is read matters. A WebGL or WebGPU canvas loses its picture once the browser has
 * shown it, so it has to be read after the page has drawn and before the browser paints. Another
 * frame callback is no help: a page that draws on demand requests its own after ours. Resize
 * observers are told after all frame callbacks and before painting, in every engine, and one that
 * starts to observe an element is always told.
 */
import type { RawElementIdentity, RawPixelTrack } from "@motionpr/core/protocol";

/** Longest side of the copies, in pixels: enough for flow to follow an object two pixels wide. */
const GRID = 128;
/** Smaller surfaces (an icon, a tracking pixel) are left out. */
const MIN_SIDE = 12;
/** Surfaces recorded at the same time: each costs a read-back per frame. */
const MAX_SURFACES = 6;
/** Frames kept per surface and window; past it every other one is dropped. */
const MAX_FRAMES = 360;
/** Luma steps below this are noise (the same as `NOISE` in flow.ts). */
const NOISE = 8;
/** A picture that has not changed for this long has come to rest. */
const QUIET_MS = 150;

/** A picture that last changed this long before an interaction was moving as it began. */
const RUNNING_MS = 70;

type SurfaceElement = HTMLCanvasElement | HTMLVideoElement;

interface Shot {
  /** Time of the frame (performance clock), and of the last frame that still showed it. */
  t: number;
  until: number;
  mediaTime: number | null;
  luma: Uint8Array;
}

interface Surface {
  el: SurfaceElement;
  /** The canvas its copies are drawn to. Its own: reading one tainted picture spoils it. */
  scratch: CanvasRenderingContext2D;
  width: number;
  height: number;
  /** Bitmap size when its first frame was read: another size is another picture. */
  source: string;
  shots: Shot[];
  /** The latest frame, and when its picture last changed at all (also below `NOISE`). */
  latest: Uint8Array | null;
  latestAt: number;
  changedAt: number;
  changedMedia: number | null;
  /** When its picture last changed visibly; null while it never has in this window. */
  movedAt: number | null;
  /** Shortest time between kept frames: 0 until the buffer was full. */
  spacing: number;
  blocked: string | null;
  resized: boolean;
  /** It was moving when the window opened. */
  carried: boolean;
  mediaTime: number | null;
}

export interface PixelRecorderHost {
  win: Window & typeof globalThis;
  now(): number;
  /** Open and closed shadow roots in the page. */
  roots(): ShadowRoot[];
  isIgnored(el: Element): boolean;
  identify(el: Element): RawElementIdentity;
  isPaused(): boolean;
}

/** Times are on the performance clock. */
export type PixelTrack = Omit<RawPixelTrack, "frames"> & {
  frames: { time: number; until: number; mediaTime?: number }[];
};

export interface PixelRecorder {
  /** Starts recording (once); called before page scripts run. */
  enable(): void;
  openWindow(): void;
  /**
   * What is moving now, or is about to: a video that was told to play. `since` is when the
   * window's interaction began: a picture that has kept moving for `limit` ms from then moves all
   * the time (a game loop, a looping video), which nothing waits for.
   */
  moving(since: number, limit: number): { finite: string[]; endless: number };
  collect(since: number, limit: number): { tracks: PixelTrack[]; leftOut: number };
}

export function createPixelRecorder(host: PixelRecorderHost): PixelRecorder {
  const { win } = host;
  const doc = win.document;
  const getContext = win.HTMLCanvasElement.prototype.getContext;
  const contexts = new WeakMap<HTMLCanvasElement, string>();
  let surfaces = new Map<SurfaceElement, Surface>();
  let leftOut = new Set<SurfaceElement>();
  let enabled = false;

  /** Canvas contexts cannot be asked for without creating one: remember what the page asked. */
  function watchContexts(): void {
    const proto = win.HTMLCanvasElement.prototype;
    proto.getContext = function patchedGetContext(this: HTMLCanvasElement, ...args: unknown[]) {
      const context = (getContext as (...a: unknown[]) => unknown).apply(this, args);
      if (context) contexts.set(this, String(args[0]).replace("experimental-", ""));
      return context;
    } as typeof proto.getContext;
    const transfer = proto.transferControlToOffscreen;
    if (typeof transfer === "function")
      proto.transferControlToOffscreen = function patchedTransfer(this: HTMLCanvasElement) {
        const offscreen = transfer.call(this);
        contexts.set(this, "offscreen");
        return offscreen;
      };
  }

  /** Contexts whose picture is gone after it was shown. */
  function forgetsPicture(el: SurfaceElement): boolean {
    return el instanceof win.HTMLCanvasElement && /^webg/.test(contexts.get(el) ?? "");
  }

  function sizeOf(el: SurfaceElement): { width: number; height: number } {
    return el instanceof win.HTMLCanvasElement
      ? { width: el.width, height: el.height }
      : { width: el.videoWidth, height: el.videoHeight };
  }

  /**
   * Firefox draws a canvas that a worker renders by waiting for that worker's next frame, and
   * every so often it waits ten seconds, with the page standing still (seen in Firefox 159).
   */
  function stallsPage(el: SurfaceElement): boolean {
    return (
      el instanceof win.HTMLCanvasElement &&
      contexts.get(el) === "offscreen" &&
      "mozInnerScreenX" in win
    );
  }

  /** In the viewport, and large enough. */
  function onScreen(el: SurfaceElement): boolean {
    const box = el.getBoundingClientRect();
    if (box.width < MIN_SIDE || box.height < MIN_SIDE) return false;
    if (box.right <= 0 || box.bottom <= 0) return false;
    if (box.left >= win.innerWidth || box.top >= win.innerHeight) return false;
    return win.getComputedStyle(el).visibility !== "hidden";
  }

  /** On the screen, with a picture. */
  function visible(el: SurfaceElement): boolean {
    const { width, height } = sizeOf(el);
    if (width < 1 || height < 1) return false;
    if (!(el instanceof win.HTMLCanvasElement) && el.readyState < 2) return false;
    return onScreen(el);
  }

  /**
   * A video that was told to play and has not moved yet, or has run out of data: it loads and
   * decodes first, which can take longer than a page at rest is waited for.
   */
  function startsSoon(el: SurfaceElement): boolean {
    if (el instanceof win.HTMLCanvasElement) return false;
    if (el.paused || el.ended || el.error || el.networkState === el.NETWORK_NO_SOURCE) return false;
    // Sound only.
    if (el.readyState >= el.HAVE_METADATA && el.videoWidth === 0) return false;
    const s = surfaces.get(el);
    if (s ? s.blocked : leftOut.has(el) || host.isIgnored(el)) return false;
    return (!s?.movedAt || el.readyState < el.HAVE_FUTURE_DATA) && onScreen(el);
  }

  function newSurface(el: SurfaceElement): Surface | null {
    const { width, height } = sizeOf(el);
    const box = el.getBoundingClientRect();
    // No finer than the screen shows it, and never stretched.
    const scale = GRID / Math.max(width, height, GRID);
    const shown = Math.max(box.width, box.height) / Math.max(width, height);
    const fit = Math.min(scale, Math.max(shown, MIN_SIDE / Math.min(width, height)));
    const canvas = doc.createElement("canvas");
    canvas.width = Math.max(MIN_SIDE, Math.round(width * fit));
    canvas.height = Math.max(MIN_SIDE, Math.round(height * fit));
    const scratch = getContext.call(canvas, "2d", {
      willReadFrequently: true,
    }) as CanvasRenderingContext2D | null;
    if (!scratch) return null;
    scratch.imageSmoothingEnabled = true;
    scratch.imageSmoothingQuality = "high";
    const surface: Surface = {
      el,
      scratch,
      width: canvas.width,
      height: canvas.height,
      source: `${width}x${height}`,
      shots: [],
      latest: null,
      latestAt: 0,
      changedAt: 0,
      changedMedia: null,
      movedAt: null,
      spacing: 0,
      blocked: stallsPage(el)
        ? "a worker draws it, and Firefox stops the page for seconds when such a canvas is read"
        : null,
      resized: false,
      carried: false,
      mediaTime: null,
    };
    surfaces.set(el, surface);
    if (el instanceof win.HTMLVideoElement) watchVideo(surface, el);
    return surface;
  }

  /** The time of the picture a video shows, on the video's own clock. */
  function watchVideo(surface: Surface, el: HTMLVideoElement): void {
    if (typeof el.requestVideoFrameCallback !== "function") return;
    // The browser only tells of pictures yet to come: the one shown now is where the video stands.
    surface.mediaTime = el.currentTime * 1000;
    const next = () =>
      el.requestVideoFrameCallback((_now, frame) => {
        surface.mediaTime = frame.mediaTime * 1000;
        if (surfaces.get(el) === surface) next();
      });
    next();
  }

  /** Luma of the surface's picture over mid-grey, or null when it cannot be read now. */
  function read(s: Surface): Uint8Array | null {
    const { scratch, width, height } = s;
    let rgba: Uint8ClampedArray;
    try {
      // Opaque, and a grey that neither black nor white content disappears on.
      scratch.fillStyle = "#808080";
      scratch.fillRect(0, 0, width, height);
      scratch.drawImage(s.el, 0, 0, width, height);
      rgba = scratch.getImageData(0, 0, width, height).data;
    } catch (error) {
      s.blocked =
        (error as Error | null)?.name === "SecurityError"
          ? "its picture comes from another origin, which the browser does not let the page read"
          : `its picture could not be read (${String((error as Error | null)?.message ?? error)})`;
      return null;
    }
    const luma = new Uint8Array(width * height);
    let low = 255;
    let high = 0;
    for (let i = 0, p = 0; i < luma.length; i++, p += 4) {
      const v = (rgba[p]! * 77 + rgba[p + 1]! * 150 + rgba[p + 2]! * 29) >> 8;
      luma[i] = v;
      if (v < low) low = v;
      if (v > high) high = v;
    }
    // One colour all over, where there was a picture: the page did not draw in this frame.
    if (low === high && s.latest && forgetsPicture(s.el)) return null;
    return luma;
  }

  function keep(s: Surface, t: number, luma: Uint8Array): void {
    const last = s.shots.at(-1);
    if (last && t - last.t < s.spacing) return;
    s.shots.push({ t, until: t, mediaTime: s.mediaTime, luma });
    if (s.shots.length < MAX_FRAMES) return;
    const [first] = s.shots;
    s.shots = s.shots.filter((_, i) => i % 2 === 0 || i === s.shots.length - 1);
    s.spacing = Math.max(s.spacing * 2, ((t - first!.t) / MAX_FRAMES) * 1.9);
  }

  function sampleSurface(s: Surface, t: number): void {
    if (s.blocked) return;
    const { width, height } = sizeOf(s.el);
    if (`${width}x${height}` !== s.source) {
      s.resized = true;
      s.source = `${width}x${height}`;
    }
    const luma = read(s);
    if (!luma) {
      // Not drawn in this frame: the browser goes on showing the last picture.
      if (!s.blocked && s.latest) s.latestAt = t;
      return;
    }
    const last = s.shots.at(-1);
    if (!last) {
      keep(s, t, luma);
      s.latest = luma;
      s.latestAt = t;
      s.changedAt = t;
      return;
    }
    let visibly = 0;
    let any = false;
    const before = s.latest!;
    for (let i = 0; i < luma.length; i++) {
      if (!any && luma[i] !== before[i]) any = true;
      const d = luma[i]! - last.luma[i]!;
      if (d >= NOISE || d <= -NOISE) visibly++;
    }
    if (any) {
      s.changedAt = t;
      s.changedMedia = s.mediaTime;
    }
    if (visibly >= 2) {
      s.movedAt = t;
      last.until = s.latestAt;
      keep(s, t, luma);
    }
    s.latest = luma;
    s.latestAt = t;
  }

  function* elements(): Generator<SurfaceElement> {
    // Live collections: reading them every frame costs nothing while the page does not change.
    yield* doc.getElementsByTagName("canvas");
    yield* doc.getElementsByTagName("video");
    for (const root of host.roots()) yield* root.querySelectorAll<SurfaceElement>("canvas, video");
  }

  function sample(t: number): void {
    for (const el of elements()) {
      if (!visible(el)) continue;
      let s = surfaces.get(el);
      if (!s) {
        if (host.isIgnored(el)) continue;
        if (surfaces.size >= MAX_SURFACES) {
          leftOut.add(el);
          continue;
        }
        s = newSurface(el) ?? undefined;
      }
      if (s) sampleSurface(s, t);
    }
  }

  function loop(): void {
    let frame = 0;
    const observer = new win.ResizeObserver(() => {
      if (host.isPaused()) return;
      try {
        sample(frame);
      } catch {
        // An element in a state that cannot be measured: the next frame tries again.
      }
    });
    const onFrame = (t: number) => {
      win.requestAnimationFrame(onFrame);
      frame = t;
      const root = doc.documentElement;
      // Observed anew, it reports its size once more, whether it changed or not.
      observer.unobserve(root);
      observer.observe(root);
    };
    win.requestAnimationFrame(onFrame);
  }

  const isMoving = (s: Surface) => s.movedAt !== null && host.now() - s.movedAt < QUIET_MS;

  function encode(shots: readonly Shot[]): string {
    let out = "";
    for (const { luma } of shots)
      for (let i = 0; i < luma.length; i += 8192)
        out += String.fromCharCode(...luma.subarray(i, i + 8192));
    return win.btoa(out);
  }

  /** CSS pixels of the page per pixel of the copies, as the element's box shows the picture. */
  function scaleOf(s: Surface): { x: number; y: number } {
    const { width, height } = sizeOf(s.el);
    const w = s.el.clientWidth || s.el.getBoundingClientRect().width;
    const h = s.el.clientHeight || s.el.getBoundingClientRect().height;
    let x = w / width;
    let y = h / height;
    const fit = win.getComputedStyle(s.el).objectFit;
    if (fit === "contain" || fit === "scale-down") x = y = Math.min(x, y);
    else if (fit === "cover") x = y = Math.max(x, y);
    else if (fit === "none") x = y = 1;
    if (fit === "scale-down") x = y = Math.min(1, x);
    return { x: (x * width) / s.width, y: (y * height) / s.height };
  }

  function trackOf(s: Surface, since: number, limit: number): PixelTrack | null {
    if (!s.el.isConnected) return null;
    // From the picture shown when the interaction began, for as long as the window lasts.
    let first = 0;
    while (first + 1 < s.shots.length && s.shots[first + 1]!.t <= since) first++;
    const shots = s.shots.slice(first).filter((shot, i) => i === 0 || shot.t <= since + limit);
    const last = shots.at(-1);
    // One change is the page drawing something else (its first picture, a cut), not movement.
    if (!s.blocked && (!last || shots.length < 3)) return null;
    const before = s.shots[first - 1];
    // (A picture that could never be read has no frame at all.)
    const running =
      shots.length > 0 &&
      since - shots[0]!.t < RUNNING_MS &&
      (before ? shots[0]!.t - before.t < RUNNING_MS : s.carried);
    const endless = isMoving(s) && host.now() - since >= limit;
    const settled = s.shots.at(-1) === last && !isMoving(s);
    // The last fractions of a slow stop stay below what counts as a change: add where it ended.
    if (last && settled && s.latest && s.changedAt > last.t && s.latest !== last.luma) {
      last.until = Math.max(last.until, last.t);
      shots.push({ t: s.changedAt, until: s.changedAt, mediaTime: s.changedMedia, luma: s.latest });
    }
    const scale = scaleOf(s);
    const video = s.el instanceof win.HTMLVideoElement ? s.el : null;
    const box = { width: s.width * scale.x, height: s.height * scale.y };
    return {
      kind: video ? "video" : "canvas",
      context: video ? null : (contexts.get(s.el as HTMLCanvasElement) ?? null),
      element: host.identify(s.el),
      size: box,
      grid: { width: s.width, height: s.height },
      scale,
      frames: shots.map((shot) => ({
        time: shot.t,
        until: Math.max(shot.t, shot.until),
        ...(shot.mediaTime === null ? {} : { mediaTime: shot.mediaTime }),
      })),
      data: encode(shots),
      running,
      endless,
      blocked: s.blocked,
      notes: [
        ...(s.resized ? ["Its bitmap changed size while it was recorded."] : []),
        ...(s.spacing > 0 ? ["Long movement: every other frame was kept."] : []),
      ],
      meta: video
        ? {
            duration: Number.isFinite(video.duration) ? video.duration * 1000 : null,
            loop: video.loop,
            playbackRate: video.playbackRate,
          }
        : {},
    };
  }

  return {
    enable() {
      if (enabled) return;
      enabled = true;
      watchContexts();
      loop();
    },
    openWindow() {
      if (!enabled) return;
      const kept = new Map<SurfaceElement, Surface>();
      for (const [el, s] of surfaces) {
        if (!el.isConnected) continue;
        // The last frame stays: it is what the next movement starts from.
        const last = s.latest && { t: s.latestAt, until: s.latestAt, luma: s.latest };
        s.shots = last ? [{ ...last, mediaTime: s.mediaTime }] : [];
        s.spacing = 0;
        s.resized = false;
        s.carried = isMoving(s);
        s.movedAt = s.carried ? s.movedAt : null;
        kept.set(el, s);
      }
      surfaces = kept;
      leftOut = new Set();
    },
    moving(since, limit) {
      const finite: string[] = [];
      let endless = 0;
      if (!enabled) return { finite, endless };
      const waitFor = (el: SurfaceElement) => {
        if (host.now() - since >= limit) endless++;
        else
          finite.push(
            `${el instanceof win.HTMLVideoElement ? "video" : "canvas"} picture of ${host.identify(el).key}`,
          );
      };
      for (const s of surfaces.values()) if (isMoving(s) && s.el.isConnected) waitFor(s.el);
      for (const el of elements()) {
        const s = surfaces.get(el);
        if (!(s && isMoving(s)) && startsSoon(el)) waitFor(el);
      }
      return { finite, endless };
    },
    collect(since, limit) {
      const tracks: PixelTrack[] = [];
      for (const s of surfaces.values()) {
        const track = trackOf(s, since, limit);
        if (track) tracks.push(track);
      }
      return { tracks, leftOut: leftOut.size };
    },
  };
}
