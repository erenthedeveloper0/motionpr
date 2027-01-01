/**
 * MotionPR adapter for Lottie (`@erenthedeveloper0/motionpr/lottie`), for `lottie-web`.
 *
 * A Lottie is drawn by its own player: an SVG whose paths change, or a canvas. A browser sees no
 * animation in either. The player knows everything there is to know, though: how many frames the
 * file has and at what rate, which part of it plays, how often, how fast and in which direction.
 * MotionPR reads that, and records one animation per playback, on the element it plays in.
 *
 * - Nothing is wrapped. The adapter adds one `enterFrame` listener per animation through the
 *   public `addEventListener()` and reads the player's public fields; the animations themselves
 *   come from `lottie.getRegisteredAnimations()`, or one by one from `attach()`.
 * - When a playback began is computed from the player's own frame counter, which advances with the
 *   time between frames: it does not depend on when a listener got to run.
 * - Deterministic replay draws a frame with the player's `renderFrame()`, which fires no event, so
 *   `enterFrame`, `complete` and the other listeners of the application never run. A playing
 *   animation is paused meanwhile and goes on from where it was.
 *
 * Outside a MotionPR capture (no agent in the page) nothing is listened to.
 */
import {
  AGENT_GLOBAL,
  PROTOCOL_VERSION,
  SUPPORTED_ENGINE_RANGES,
  type AdapterAnimation,
  type AdapterCapability,
  type AdapterDiagnostic,
  type MetaValue,
  type MotionprAdapter,
  type PlayStateValue,
} from "@motionpr/core/protocol";

/** lottie-web versions this adapter is tested against. */
export const SUPPORTED_LOTTIE_RANGE: string = SUPPORTED_ENGINE_RANGES.lottie;
const ADAPTER_ID = "lottie";
const CAPABILITIES: readonly AdapterCapability[] = ["animations", "replay"];
/** Playbacks kept per animation and window (a button that is clicked all the time). */
const MAX_RUNS = 200;
/** How far (ms) the frame counter may be from a playback's clock before it is another playback. */
const DISCONTINUITY_MS = 34;
/** An animation that says it plays but showed no frame for this long is not waited for. */
const STALLED_MS = 1000;
/** Frames set by the page itself before they count as scrubbing. */
const SCRUBBED = 3;

// ---------------------------------------------------------------------------------------------
// Structural view of lottie-web's API (no runtime dependency on it)
// ---------------------------------------------------------------------------------------------

/** The members of lottie-web's `AnimationItem` the adapter uses. */
export interface LottieAnimationLike {
  name: string;
  isLoaded: boolean;
  isPaused: boolean;
  currentFrame: number;
  currentRawFrame: number;
  /** First frame and length of the part that plays (the whole file, or a segment of it). */
  firstFrame: number;
  totalFrames: number;
  frameRate: number;
  playSpeed: number;
  playDirection: number;
  playCount: number;
  loop: boolean | number;
  isSubframeEnabled: boolean;
  /** Segments waiting to be played after this one. */
  segments: unknown;
  play(): void;
  pause(): void;
  addEventListener(name: "enterFrame" | "destroy", callback: () => void): unknown;
  removeEventListener(name: "enterFrame" | "destroy", callback: () => void): void;
}

/** The members of the player (`import lottie from "lottie-web"`) the adapter uses. */
export interface LottiePlayerLike {
  loadAnimation(params: never): unknown;
  /** Every build has it, but lottie-web's own types leave it out: `register()` checks for it. */
  getRegisteredAnimations?(): unknown[];
  readonly version?: string;
}

/** Members lottie-web has but does not declare; each is checked before it is used. */
interface Undeclared {
  wrapper?: unknown;
  animType?: unknown;
  renderer?: { canvasContext?: { canvas?: unknown } } | null;
  animationData?: { ip?: unknown; op?: unknown } | null;
  markers?: { time?: unknown; duration?: unknown; payload?: { name?: unknown } }[];
  renderFrame?: () => void;
}

export interface LottieAttachOptions {
  /** Stable name of this animation (default: its `name`, or `lottie`). */
  name?: string;
  /** Attach even without a MotionPR agent in the page (tests, debugging). */
  force?: boolean;
}

export interface LottieHandle {
  /** True while MotionPR is capturing this page and observes the animation or the player. */
  readonly active: boolean;
  /** Adapter health: errors swallowed while observing, replaying or restoring. */
  getDiagnostics(): AdapterDiagnostic[];
  /** Removes the adapter's listeners. Never stops, seeks or destroys an animation. */
  dispose(): void;
}

// ---------------------------------------------------------------------------------------------
// Playbacks
// ---------------------------------------------------------------------------------------------

/** One stretch of play: from a start, at one speed, through one part of the file. */
export interface Playback {
  /** When it began (performance clock), and the frame it began at (within the part). */
  start: number;
  from: number;
  /** Frames per ms; negative when it plays backwards. */
  rate: number;
  first: number;
  total: number;
  /** How often the part plays; Infinity for an endless loop. */
  iterations: number;
  /** When it was paused, or another playback took over; null while it goes on or ran to its end. */
  stopped: number | null;
}

/**
 * The frame (within its part) a playback shows at a time, as lottie-web counts: a part that does
 * not start over ends on its last frame, one before `total`; backwards it ends on frame 0.
 */
export function frameAt(p: Playback, time: number): number {
  const at = Math.max(p.start, p.stopped === null ? time : Math.min(time, p.stopped));
  const speed = Math.abs(p.rate);
  const backwards = p.rate < 0;
  const begun = backwards ? p.total - p.from : p.from;
  const end = p.iterations * p.total - (backwards ? 0 : 1);
  // (A playback that begins on its last frame stays there.)
  const way = Math.min(begun + (at - p.start) * speed, Math.max(begun, end));
  if (way >= end) return backwards ? 0 : p.total - 1;
  const within = way % p.total;
  return backwards ? p.total - within : within;
}

interface Run extends Playback {
  id: number;
  state: PlayStateValue;
  /** Its start was computed back from a frame: the animation was playing when it was found. */
  inferred: boolean;
  /** Speed as set (`setSpeed()`), without the direction. */
  speed: number;
  frameRate: number;
  loop: boolean | number;
}

interface Session {
  item: LottieAnimationLike;
  id: number;
  name: string | null;
  listener: () => void;
  destroyed: () => void;
  /** Playbacks of this window, oldest first; `run` is the one going on. */
  runs: Run[];
  run: Run | null;
  /** The last frame seen. */
  last: { t: number; raw: number; first: number; total: number };
  /** Frames the page set itself while the animation was paused. */
  scrubs: number;
  /** Set after a replay: the playback goes on as if no time had passed. */
  resumed: boolean;
  gone: boolean;
}

const registered = (player: LottiePlayerLike): unknown[] =>
  player.getRegisteredAnimations?.() ?? [];

const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** The time of the current frame, which the player's own frame callback was given too. */
function frameNow(): number {
  const now = performance.now();
  const t = (typeof document === "undefined" ? null : document.timeline)?.currentTime;
  return finite(t) && Math.abs(now - t) < 1000 ? t : now;
}

function isAnimationItem(value: unknown): value is LottieAnimationLike {
  const item = value as Partial<LottieAnimationLike> | null;
  return (
    typeof item === "object" &&
    item !== null &&
    typeof item.addEventListener === "function" &&
    typeof item.play === "function" &&
    "currentRawFrame" in item &&
    "totalFrames" in item
  );
}

function elementOf(item: LottieAnimationLike): Element | null {
  const { wrapper, renderer } = item as Undeclared;
  // Without a container the animation is drawn into a canvas of the page's own.
  for (const el of [wrapper, renderer?.canvasContext?.canvas])
    if (typeof Element !== "undefined" && el instanceof Element) return el;
  return null;
}

// ---------------------------------------------------------------------------------------------
// Adapter
// ---------------------------------------------------------------------------------------------

class LottieAdapter implements MotionprAdapter {
  readonly name = ADAPTER_ID;
  readonly protocol = PROTOCOL_VERSION;
  readonly supportedRange = SUPPORTED_LOTTIE_RANGE;
  readonly capabilities = CAPABILITIES;
  disposed = false;
  readonly players = new Map<LottiePlayerLike, number>();
  readonly sessions: Session[] = [];
  #byItem = new WeakMap<object, Session>();
  #diagnostics = new Map<string, AdapterDiagnostic>();
  #counter = 0;
  #frame: number | null = null;
  #sampled = new Set<Session>();
  #replay: { session: Session; frame: number; playing: boolean }[] | null = null;

  get version(): string | undefined {
    for (const player of this.players.keys())
      if (typeof player.version === "string") return player.version;
    return undefined;
  }

  #diagnose(code: string, message: string, level: AdapterDiagnostic["level"] = "warning"): void {
    if (this.#diagnostics.size < 50)
      this.#diagnostics.set(`${code}:${message}`, { level, code, message });
  }

  diagnostics(): AdapterDiagnostic[] {
    return [...this.#diagnostics.values()];
  }

  /** Looks for new animations and for playbacks that ended, once per frame. */
  watch(): void {
    if (this.#frame !== null || this.disposed) return;
    const tick = () => {
      this.#frame = requestAnimationFrame(tick);
      if (!this.#replay) this.refresh();
    };
    this.#frame = requestAnimationFrame(tick);
  }

  refresh(): void {
    for (const player of this.players.keys()) {
      try {
        for (const item of registered(player))
          if (isAnimationItem(item) && !this.#byItem.has(item)) this.attach(item, null);
      } catch (error) {
        this.#diagnose("LOTTIE_PLAYER_FAILED", `Could not list animations: ${String(error)}`);
      }
    }
    for (const s of this.sessions) this.#settle(s);
  }

  attach(item: LottieAnimationLike, name: string | null): Session {
    const known = this.#byItem.get(item);
    if (known) {
      if (name) known.name = name;
      return known;
    }
    const s: Session = {
      item,
      id: ++this.#counter,
      name,
      listener: () => {
        try {
          this.#observe(s);
        } catch (error) {
          this.#diagnose("LOTTIE_OBSERVE_FAILED", `Could not read a frame: ${String(error)}`);
        }
      },
      destroyed: () => {
        this.#end(s, "finished");
        s.gone = true;
      },
      runs: [],
      run: null,
      last: { t: frameNow(), raw: 0, first: 0, total: 0 },
      scrubs: 0,
      resumed: false,
      gone: false,
    };
    this.#byItem.set(item, s);
    this.sessions.push(s);
    item.addEventListener("enterFrame", s.listener);
    item.addEventListener("destroy", s.destroyed);
    if (item.isLoaded) {
      const { currentRawFrame: raw, firstFrame: first, totalFrames: total } = item;
      const rate = this.#rate(item);
      const begun = rate < 0 ? total - raw : raw;
      // It plays already: as far as anyone can tell, from the start.
      if (!item.isPaused && rate && begun > 0)
        this.#begin(s, s.last.t - begun / Math.abs(rate), rate < 0 ? total : 0, true);
      s.last = { t: s.last.t, raw, first, total };
    }
    return s;
  }

  /** Frames per ms, negative backwards (lottie-web's `frameModifier`). */
  #rate(item: LottieAnimationLike): number {
    const rate = (item.frameRate / 1000) * item.playSpeed * item.playDirection;
    return Number.isFinite(rate) ? rate : 0;
  }

  /** How often the current part plays from here on. */
  #iterations(item: LottieAnimationLike): number {
    // Once its part is over the next one in the queue follows.
    if (Array.isArray(item.segments) && item.segments.length) return 1;
    const { loop, playCount } = item;
    if (loop === true) return Infinity;
    if (!loop || !finite(loop)) return 1;
    // `loop: 2` starts over twice; backwards lottie-web only takes back what was played before.
    return this.#rate(item) < 0
      ? 1 + Math.max(0, finite(playCount) ? playCount : 0)
      : 1 + Math.max(0, loop - (finite(playCount) ? playCount : 0));
  }

  #begin(s: Session, start: number, from: number, inferred: boolean): Run {
    const { item } = s;
    const run: Run = {
      id: ++this.#counter,
      start,
      from,
      rate: this.#rate(item),
      first: item.firstFrame,
      total: item.totalFrames,
      iterations: this.#iterations(item),
      stopped: null,
      state: "running",
      inferred,
      speed: Math.abs(item.playSpeed),
      frameRate: item.frameRate,
      loop: item.loop,
    };
    s.run = run;
    s.runs.push(run);
    if (s.runs.length > MAX_RUNS) s.runs.shift();
    return run;
  }

  /** The playback going on is over: paused, replaced by another one, or its animation is gone. */
  #end(s: Session, state: PlayStateValue, at = s.last.t): void {
    const { run } = s;
    s.run = null;
    if (!run) return;
    run.state = state;
    const raw = frameAt(run, at);
    const last = run.rate < 0 ? raw <= 0 : raw >= run.total - 1;
    if (last && this.#way(run, at) >= (run.iterations - 1) * run.total) run.state = "finished";
    else run.stopped = at;
  }

  /** Ends a playback whose animation was paused, or came to its last frame, since. */
  #settle(s: Session): void {
    if (s.run && !s.gone && s.item.isPaused) this.#end(s, "paused");
  }

  /** The player drew a frame. */
  #observe(s: Session): void {
    if (this.#replay || s.gone) return;
    const { item, last } = s;
    const { currentRawFrame: raw, firstFrame: first, totalFrames: total } = item;
    const t = frameNow();
    s.last = { t, raw, first, total };
    if (item.isPaused) {
      // Drawn at load, or sent to a frame by the page; what played ended before that.
      if (s.run) this.#end(s, "paused", last.t);
      else if (last.total && raw !== last.raw) s.scrubs++;
      return;
    }
    const rate = this.#rate(item);
    if (!rate || !(total > 0)) return;
    const same = last.first === first && last.total === total;
    const went = (raw - last.raw) / rate;
    const { run } = s;
    if (run && same && run.rate === rate) {
      if (s.resumed) {
        // The replay took time the animation did not see.
        s.resumed = false;
        run.start += t - last.t - (went >= 0 && went < DISCONTINUITY_MS * 3 ? went : 0);
      }
      const off = Math.abs(frameAt(run, t) - raw);
      const apart = run.iterations > 1 ? Math.min(off, total - off) : off;
      if (apart <= DISCONTINUITY_MS * Math.abs(rate) + 1) {
        run.iterations = Math.min(run.iterations, this.#iterationsLeft(run, item));
        return;
      }
    }
    s.resumed = false;
    if (run) this.#end(s, "finished", last.t);
    // It went on from the frame it showed last, unless it was sent somewhere else.
    const onward = same && went > 0 && went <= t - last.t + DISCONTINUITY_MS;
    this.#begin(s, onward ? t - went : t, onward ? last.raw : raw, false);
  }

  /** `playSegments()` and `setLoop()` may shorten a playback that is going on. */
  #iterationsLeft(run: Run, item: LottieAnimationLike): number {
    if (Array.isArray(item.segments) && item.segments.length)
      return Math.floor(this.#way(run, frameNow()) / run.total) + 1;
    if (!item.loop && run.loop) return Math.floor(this.#way(run, frameNow()) / run.total) + 1;
    return Infinity;
  }

  /** Frames played since the part's first start. */
  #way(run: Run, t: number): number {
    const begun = run.rate < 0 ? run.total - run.from : run.from;
    return begun + Math.max(0, t - run.start) * Math.abs(run.rate);
  }

  beginWindow(): void {
    this.refresh();
    for (let i = this.sessions.length - 1; i >= 0; i--) {
      const s = this.sessions[i]!;
      s.runs = s.run ? [s.run] : [];
      s.scrubs = 0;
      if (s.gone) this.sessions.splice(i, 1);
    }
  }

  isAnimating(): boolean {
    this.refresh();
    return this.sessions.some(
      (s) =>
        s.run !== null &&
        Number.isFinite(s.run.iterations) &&
        performance.now() - s.last.t < STALLED_MS,
    );
  }

  collect(): AdapterAnimation[] {
    this.refresh();
    this.#sampled = new Set();
    const out: AdapterAnimation[] = [];
    for (const s of this.sessions) {
      const target = elementOf(s.item);
      const name = s.name ?? (s.item.name || null) ?? ADAPTER_ID;
      for (const run of s.runs) {
        if (run.stopped !== null && run.stopped <= run.start) continue;
        out.push(this.#record(s, run, target, name));
      }
      if (s.scrubs >= SCRUBBED)
        this.#diagnose(
          "LOTTIE_SCRUBBED",
          `The page sets the frames of Lottie "${name}" itself (goToAndStop): such movement has no timing to record. What sets them (a GSAP tween, the scroll) is recorded where MotionPR knows it.`,
          "info",
        );
    }
    return out;
  }

  #record(s: Session, run: Run, target: Element | null, name: string): AdapterAnimation {
    const item = s.item as LottieAnimationLike & Undeclared;
    const ms = (frames: number) => (frames / run.frameRate) * 1000;
    const begun = run.rate < 0 ? run.total - run.from : run.from;
    // The player stops on the last frame and turns round there: a frame is not a late start.
    const partly = begun > 1.01;
    const active =
      run.stopped !== null
        ? (run.stopped - run.start) * run.speed
        : partly && Number.isFinite(run.iterations)
          ? ms(run.iterations * run.total - begun)
          : undefined;
    const whole =
      run.first === Math.round(Number(item.animationData?.ip ?? run.first)) &&
      run.total === Math.floor(Number(item.animationData?.op) - Number(item.animationData?.ip));
    const marker = (item.markers ?? []).find(
      (m) => m.time === run.first && m.duration === run.total,
    )?.payload?.name;
    const meta: Record<string, MetaValue> = {
      frames: run.total,
      frameRate: run.frameRate,
      renderer: typeof item.animType === "string" ? item.animType : null,
      loop: run.loop,
      ...(whole ? {} : { segment: `${run.first}–${run.first + run.total}` }),
      ...(typeof marker === "string" ? { marker } : {}),
      ...(partly ? { fromFrame: Math.round(run.first + run.from) } : {}),
    };
    const samplable =
      !s.gone && target !== null && target.isConnected && typeof item.renderFrame === "function";
    if (samplable) this.#sampled.add(s);
    return {
      id: `${s.id}:${run.id}`,
      name,
      target,
      ...(target ? {} : { objectKey: name }),
      startTime: run.start,
      duration: ms(run.total),
      delay: 0,
      iterations: run.iterations,
      ...(active === undefined ? {} : { activeDuration: active }),
      direction: run.rate < 0 ? "reverse" : "normal",
      playbackRate: run.speed,
      // The easing is in the file, keyframe by keyframe; the player goes through it evenly.
      easing: { value: "linear" },
      easingKind: "css",
      properties: [],
      playState: run.state,
      type: "custom",
      driver: "javascript",
      timeline: "adapter",
      provenance: {
        startTime: run.inferred ? "inferred" : "observed",
        duration: "declared",
        delay: "declared",
        iterations: "declared",
        easing: "declared",
      },
      meta,
      notes: s.gone ? ["The animation was destroyed; recorded with its timing only."] : [],
      samplable,
    };
  }

  // -------------------------------------------------------------------------------------------
  // Replay
  // -------------------------------------------------------------------------------------------

  /** Draws a frame of the whole file. Fires no event. */
  #draw(s: Session, frame: number): void {
    const item = s.item as LottieAnimationLike & Undeclared;
    item.currentFrame = frame - item.firstFrame;
    item.renderFrame?.();
  }

  beginReplay(): void {
    this.#replay = [];
    for (const session of this.sessions) {
      const { item } = session;
      if (session.gone || !item.isLoaded) continue;
      const playing = !item.isPaused;
      // Everything stands still, also what is not replayed.
      if (playing) item.pause();
      if (playing || this.#sampled.has(session))
        this.#replay.push({ session, frame: item.currentFrame, playing });
    }
  }

  seek(timeMs: number): void {
    for (const s of this.#sampled) {
      if (s.gone || !s.runs.length) continue;
      let run = s.runs[0]!;
      for (const r of s.runs) if (r.start <= timeMs) run = r;
      try {
        const raw = frameAt(run, timeMs);
        this.#draw(s, run.first + (s.item.isSubframeEnabled ? raw : Math.trunc(raw)));
      } catch (error) {
        this.#diagnose("LOTTIE_SEEK_FAILED", `Could not draw a Lottie frame: ${String(error)}`);
      }
    }
  }

  endReplay(): void {
    const state = this.#replay ?? [];
    for (const { session, frame, playing } of state) {
      const { item } = session;
      try {
        item.currentFrame = frame;
        if (this.#sampled.has(session)) (item as Undeclared).renderFrame?.();
        if (playing) {
          session.resumed = true;
          item.play();
        }
      } catch (error) {
        this.#diagnose(
          "LOTTIE_RESTORE_FAILED",
          `Could not restore a Lottie animation after replay: ${String(error)}`,
          "error",
        );
      }
    }
    this.#replay = null;
  }

  // -------------------------------------------------------------------------------------------

  detach(s: Session): void {
    const i = this.sessions.indexOf(s);
    if (i < 0) return;
    this.sessions.splice(i, 1);
    this.#byItem.delete(s.item);
    if (s.gone) return;
    try {
      s.item.removeEventListener("enterFrame", s.listener);
      s.item.removeEventListener("destroy", s.destroyed);
    } catch {
      // destroyed meanwhile: its listeners went with it
    }
  }

  dispose(): void {
    if (this.disposed) return;
    if (this.#replay) this.endReplay();
    this.disposed = true;
    if (this.#frame !== null) cancelAnimationFrame(this.#frame);
    for (const s of [...this.sessions]) this.detach(s);
    this.players.clear();
  }
}

// ---------------------------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------------------------

function agent(): {
  registerAdapter(a: MotionprAdapter): void;
  unregisterAdapter?(a: MotionprAdapter): void;
} | null {
  if (typeof window === "undefined") return null;
  return (
    (
      window as unknown as Record<string, { registerAdapter(a: MotionprAdapter): void } | undefined>
    )[AGENT_GLOBAL] ?? null
  );
}

const INACTIVE: LottieHandle = Object.freeze({
  active: false,
  getDiagnostics: () => [],
  dispose: () => undefined,
});

let shared: LottieAdapter | null = null;

function adapterFor(page: ReturnType<typeof agent>): LottieAdapter {
  if (!shared || shared.disposed) {
    shared = new LottieAdapter();
    page?.registerAdapter(shared);
    shared.watch();
  }
  return shared;
}

/** A handle on one thing observed; the adapter goes when the last one does. */
function handleOf(adapter: LottieAdapter, release: () => void): LottieHandle {
  let released = false;
  return {
    get active() {
      return !released && !adapter.disposed;
    },
    getDiagnostics: () => (released ? [] : adapter.diagnostics()),
    dispose() {
      if (released) return;
      released = true;
      release();
      if (adapter.players.size || adapter.sessions.length) return;
      adapter.dispose();
      agent()?.unregisterAdapter?.(adapter);
      if (shared === adapter) shared = null;
    },
  };
}

export const motionprLottie = {
  /**
   * Observes every animation of a lottie-web player, those it loads later included. Call it once,
   * before or after `loadAnimation()`.
   */
  register(
    lottie: LottiePlayerLike,
    options: Pick<LottieAttachOptions, "force"> = {},
  ): LottieHandle {
    const page = agent();
    if (!page && !options.force) return INACTIVE;
    if (!lottie || typeof lottie.getRegisteredAnimations !== "function")
      throw new TypeError(
        'motionprLottie.register() expects the lottie-web player (import lottie from "lottie-web"). For one animation, use motionprLottie.attach(animation).',
      );
    const adapter = adapterFor(page);
    adapter.players.set(lottie, (adapter.players.get(lottie) ?? 0) + 1);
    adapter.refresh();
    return handleOf(adapter, () => {
      const left = (adapter.players.get(lottie) ?? 1) - 1;
      if (left > 0) return void adapter.players.set(lottie, left);
      adapter.players.delete(lottie);
      const own = new Set<unknown>(registered(lottie));
      for (const s of [...adapter.sessions])
        if (own.has(s.item) && !attached.has(s.item)) adapter.detach(s);
    });
  },

  /**
   * Observes one animation: what `lottie.loadAnimation()` returns, or what a component library
   * hands out as its animation item. Attaching it twice observes it once.
   */
  attach(animation: LottieAnimationLike, options: LottieAttachOptions = {}): LottieHandle {
    const page = agent();
    if (!page && !options.force) return INACTIVE;
    if (!isAnimationItem(animation))
      throw new TypeError(
        "motionprLottie.attach() expects a lottie-web animation (const animation = lottie.loadAnimation({ … }); motionprLottie.attach(animation)).",
      );
    const adapter = adapterFor(page);
    const session = adapter.attach(animation, options.name ?? null);
    attached.set(animation, (attached.get(animation) ?? 0) + 1);
    return handleOf(adapter, () => {
      const left = (attached.get(animation) ?? 1) - 1;
      if (left > 0) return void attached.set(animation, left);
      attached.delete(animation);
      const listed = [...adapter.players.keys()].some((p) => registered(p).includes(animation));
      if (!listed) adapter.detach(session);
    });
  },

  /** True while a capturing MotionPR agent observes at least one player or animation. */
  isActive(): boolean {
    return (
      shared !== null && !shared.disposed && (shared.players.size > 0 || shared.sessions.length > 0)
    );
  },
};

/** Animations attached by hand, with how many handles hold them. */
const attached = new Map<LottieAnimationLike, number>();

export default motionprLottie;
