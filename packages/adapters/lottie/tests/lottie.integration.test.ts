/**
 * The Lottie adapter with the real lottie-web, in the engine named by MOTIONPR_TEST_BROWSER (CI
 * runs this file in Chromium, Firefox and WebKit). The Lottie is 30 frames at 30 per second.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  resolveConfig,
  type AnimationRecord,
  type Checkpoint,
  type MotionprConfig,
} from "@motionpr/core";
import { AGENT_SOURCE, checkAdapter } from "@motionpr/capture";
import { compareCaptures, pixelMetrics } from "@motionpr/comparison";
import { startHarness, type Captured, type Harness } from "./harness.ts";

let h: Harness;
beforeAll(async () => {
  h = await startHarness();
});
afterAll(async () => {
  await h?.close();
});

/** Clicks the buttons of the fixture one after the other, each with its own checkpoint. */
const click = (...ids: string[]) =>
  ids.flatMap((id) => [
    { type: "click", selector: `[data-testid=${id}]` },
    { type: "waitForAnimations" },
    { type: "capture", label: id },
  ]);

function checkpoints({ bundle }: Captured): Checkpoint[] {
  const scenario = bundle.scenarios[0]!;
  expect(scenario.status, scenario.error?.message).toBe("passed");
  return scenario.checkpoints;
}

const one = (cp: Checkpoint): AnimationRecord => {
  expect(cp.animations.map((a) => a.id)).toHaveLength(1);
  return cp.animations[0]!;
};

async function compare(before: Captured, after: Captured) {
  const config = resolveConfig({ baseURL: h.server.url, scenarios: [{ id: "x" }] }).comparison;
  return compareCaptures({ baseline: before, candidate: after, config });
}

const withFrames: Partial<MotionprConfig> = {
  capture: {
    samples: 5,
    waitForNetworkIdle: false,
    frames: { enabled: true, fps: 10, maxFrames: 20 },
  },
};

describe("Lottie adapter: records (real lottie-web)", () => {
  it("records a playback with the timing in the file", async () => {
    const [cp] = checkpoints(await h.capture("/lottie.html", click("play")));
    const r = one(cp!);
    expect(r).toMatchObject({
      name: "lottie",
      source: "lottie",
      type: "custom",
      driver: "javascript",
      element: { key: "test-id:stage" },
      startTime: 0,
      playState: "finished",
      timing: {
        duration: 1000,
        delay: 0,
        iterations: 1,
        direction: "normal",
        playbackRate: 1,
        easing: { value: "linear" },
      },
      provenance: { duration: "declared", startTime: "observed" },
      completeness: { status: "complete" },
      meta: { frames: 30, frameRate: 30, renderer: "svg", loop: false },
    });
    expect(r.meta).not.toHaveProperty("segment");
    expect(cp!.window).toMatchObject({ origin: "trigger", end: 1000 });
  });

  it("records speed, direction, repeats and endless loops as the player has them", async () => {
    const [[fast, back], [twice], [endless]] = await Promise.all([
      h.capture("/lottie.html", click("fast", "back")).then(checkpoints),
      h.capture("/lottie.html", click("twice")).then(checkpoints),
      h
        .capture("/lottie.html", [
          { type: "click", selector: "[data-testid=endless]" },
          { type: "wait", duration: 300 },
          { type: "capture", label: "endless" },
        ])
        .then(checkpoints),
    ]);
    expect(one(fast!).timing).toMatchObject({ duration: 1000, playbackRate: 2, iterations: 1 });
    expect(fast!.window.end).toBe(500);
    // From the last frame back to the first, at the speed set before.
    expect(one(back!).timing).toMatchObject({
      direction: "reverse",
      playbackRate: 2,
      iterations: 1,
    });
    expect(one(back!).startTime).toBe(0);
    expect(one(back!).meta).not.toHaveProperty("fromFrame");
    // `loop: 2` starts over twice.
    expect(one(twice!).timing).toMatchObject({ duration: 1000, iterations: 3 });
    expect(twice!.window.end).toBe(3000);
    expect(one(endless!)).toMatchObject({
      playState: "running",
      timing: { iterations: "infinite" },
    });
  });

  it("records the part that plays: from the middle, a marker, a queue of segments", async () => {
    const [[middle, marker], [queue]] = await Promise.all([
      h.capture("/lottie.html", click("middle", "marker")).then(checkpoints),
      h.capture("/lottie.html", click("queue")).then(checkpoints),
    ]);
    const half = one(middle!);
    expect(half.timing.duration).toBe(1000);
    expect(half.timing.activeDuration).toBeCloseTo(500, 0);
    expect(half.meta).toMatchObject({ fromFrame: 15 });
    expect(one(marker!)).toMatchObject({ meta: { marker: "out", segment: "10–30", frames: 20 } });
    expect(one(marker!).timing.duration).toBeCloseTo(666.7, 0);
    const parts = queue!.animations.map((a) => a);
    expect(parts.map((a) => a.meta.segment)).toEqual(["0–10", "10–30"]);
    expect(parts.map((a) => Math.round(a.timing.duration!))).toEqual([333, 667]);
    // The second follows the first; lottie-web changes over on the last frame of a part.
    expect(Math.abs(parts[1]!.startTime! - 300)).toBeLessThan(60);
  });

  it("records where a playback was stopped, and what was destroyed, without replaying it", async () => {
    const [[interrupted], [destroyed]] = await Promise.all([
      h.capture("/lottie.html", click("interrupt")).then(checkpoints),
      h.capture("/lottie.html", click("destroy")).then(checkpoints),
    ]);
    const r = one(interrupted!);
    expect(r.playState).toBe("paused");
    expect(r.timing.duration).toBe(1000);
    expect(Math.abs(r.timing.activeDuration! - 400)).toBeLessThan(120);
    const gone = one(destroyed!);
    expect(gone.timing.duration).toBe(1000);
    expect(gone.completeness).toMatchObject({
      status: "metadata-only",
      reasons: expect.arrayContaining([expect.stringContaining("destroyed")]),
    });
  });

  it("finds animations loaded later, by itself", async () => {
    const [cp] = checkpoints(await h.capture("/lottie.html", click("late")));
    const r = one(cp!);
    expect(r.element.key).toBe("test-id:second");
    expect(r.timing).toMatchObject({ duration: 500, iterations: 1 });
    expect(r.startTime).toBe(0);
  });

  it("takes the name the page gives: the animation's own, or the one passed to attach()", async () => {
    const [[named], [attached]] = await Promise.all([
      h.capture("/lottie.html?name=tick", click("play")).then(checkpoints),
      h.capture("/lottie.html?attach=1", click("play")).then(checkpoints),
    ]);
    expect(one(named!).name).toBe("tick");
    expect(one(attached!).name).toBe("tick");
  });

  it("says that frames the page sets itself have no timing", async () => {
    const captured = await h.capture("/lottie.html", click("scrub"));
    expect(checkpoints(captured)[0]!.animations).toEqual([]);
    const status = captured.bundle.scenarios[0]!.adapters.find((a) => a.id === "lottie")!;
    expect(status).toMatchObject({
      status: "active",
      protocol: 2,
      versionStatus: "supported",
      capabilities: ["animations", "replay"],
    });
    expect(status.diagnostics.map((d) => d.code)).toEqual(["LOTTIE_SCRUBBED"]);
  });
});

describe("Lottie adapter: replay and comparison", () => {
  it.each(["svg", "canvas"])(
    "renders any moment of it, the same every time (%s)",
    async (renderer) => {
      const path = `/lottie.html?renderer=${renderer}`;
      const before = await h.capture(path, click("play"), withFrames);
      const after = await h.capture(path, click("play"), withFrames);
      const [cp] = checkpoints(before);
      expect(one(cp!).meta.renderer).toBe(renderer);
      // A frame every 100 ms of one second, and the square is somewhere else on each.
      expect(cp!.frames.length).toBe(11);
      expect(new Set(cp!.frames.map((f) => f.asset)).size).toBeGreaterThanOrEqual(8);
      const result = await compare(before, after);
      expect(result.differences).toEqual([]);
      const divergence = result.scenarios[0]!.checkpoints[0]!.frameDivergence;
      expect(Math.max(...divergence.map((d) => d.ratio ?? 0))).toBe(0);
    },
  );

  it("reports a longer file and another speed", async () => {
    const both = click("play", "fast");
    const result = await compare(
      await h.capture("/lottie.html", both),
      await h.capture("/lottie.html?variant=candidate", both),
    );
    const changes = result.scenarios[0]!.checkpoints.map((c) => c.animations[0]!.changes);
    expect(changes[0]!.find((c) => c.kind === "duration")).toMatchObject({
      before: 1000,
      after: 1500,
      measurement: "measured",
    });
    expect(changes[1]!.some((c) => c.property === undefined && /rate|speed/i.test(c.message))).toBe(
      true,
    );
  });

  it("leaves a canvas Lottie to pixel motion as well, and the two agree on how long it took", async () => {
    const pixels = { capture: { samples: 5, waitForNetworkIdle: false, pixelMotion: true } };
    const [canvas, svg] = await Promise.all([
      h.capture("/lottie.html?renderer=canvas", click("play"), pixels).then(checkpoints),
      h.capture("/lottie.html", click("play"), pixels).then(checkpoints),
    ]);
    expect(one(canvas![0]!).timing.duration).toBe(1000);
    const picture = canvas![0]!.pixelMotion!;
    expect(picture).toHaveLength(1);
    expect(picture[0]!.id).toBe("canvas:path:test-id:stage>canvas");
    const { duration } = pixelMetrics(picture[0]!);
    expect(Math.abs(duration! - 967)).toBeLessThan(200);
    // An SVG is not a picture.
    expect(one(svg![0]!).timing.duration).toBe(1000);
    expect(svg![0]!.pixelMotion).toEqual([]);
  });

  it("fires no callback of the page during replay, and leaves it as it was", async () => {
    for (const renderer of ["svg", "canvas"]) {
      const context = await h.browser.newContext();
      await context.addInitScript({ content: AGENT_SOURCE });
      const page = await context.newPage();
      await page.goto(`${h.server.url}/lottie.html?renderer=${renderer}`);
      await page.click("[data-testid=play]");
      await page.evaluate(() => window.__MOTIONPR_AGENT__!.waitForSettle(5000, 120));
      const read = () =>
        page.evaluate(() => {
          const w = window as unknown as {
            calls: Record<string, number>;
            stage: { currentFrame: number; currentRawFrame: number; isPaused: boolean };
          };
          const canvas = document.querySelector("canvas");
          return {
            calls: { ...w.calls },
            frame: [w.stage.currentFrame, w.stage.currentRawFrame, w.stage.isPaused],
            picture:
              canvas?.toDataURL() ?? document.querySelector("[data-testid=stage]")!.innerHTML,
          };
        });
      const before = await read();
      expect(before.calls).toMatchObject({ complete: 1, loopComplete: 0 });
      expect(before.calls["enterFrame"]).toBeGreaterThan(8);
      const pictures = await page.evaluate(() => {
        const agent = window.__MOTIONPR_AGENT__!;
        const look = () =>
          document.querySelector("canvas")?.toDataURL() ??
          document.querySelector("[data-testid=stage]")!.innerHTML;
        const { origin } = agent.collect();
        agent.beginReplay();
        const seen = [0, 300, 600, 300].map((t) => {
          agent.seek(t);
          return look();
        });
        agent.endReplay();
        return { origin: origin.kind, seen };
      });
      expect(pictures.seen[1]).toBe(pictures.seen[3]);
      expect(new Set(pictures.seen).size).toBe(3);
      await page.waitForTimeout(150);
      expect(await read(), renderer).toEqual(before);
      // It still plays as before.
      await page.click("[data-testid=play]");
      await page.evaluate(() => window.__MOTIONPR_AGENT__!.waitForSettle(5000, 120));
      expect((await read()).calls["complete"]).toBe(2);
      await context.close();
    }
  });

  it("holds an endless loop during replay, and it goes on from where it was", async () => {
    const context = await h.browser.newContext();
    await context.addInitScript({ content: AGENT_SOURCE });
    const page = await context.newPage();
    await page.goto(`${h.server.url}/lottie.html`);
    await page.click("[data-testid=endless]");
    await page.waitForTimeout(400);
    const result = await page.evaluate(async () => {
      const agent = window.__MOTIONPR_AGENT__!;
      const stage = (window as unknown as { stage: { currentRawFrame: number; isPaused: boolean } })
        .stage;
      const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
      const records = () => agent.collect().animations.map((a) => a.timing.iterations);
      const first = records();
      agent.beginReplay();
      const at = stage.currentRawFrame;
      agent.seek(100);
      await sleep(250);
      const held = stage.currentRawFrame === at && stage.isPaused;
      agent.endReplay();
      const back = stage.currentRawFrame === at && !stage.isPaused;
      await sleep(200);
      const moved = stage.currentRawFrame !== at;
      agent.openWindow();
      await sleep(100);
      return { first, held, back, moved, next: records() };
    });
    // One playback before and after: the pause for the replay is not a new one.
    expect(result).toEqual({
      first: ["infinite"],
      held: true,
      back: true,
      moved: true,
      next: ["infinite"],
    });
    await context.close();
  });
});

describe("Lottie adapter: lifecycle", () => {
  it("listens to nothing without a MotionPR agent", async () => {
    const page = await h.browser.newPage();
    await page.goto(`${h.server.url}/lottie.html`);
    const state = await page.evaluate(() => {
      const w = window as unknown as {
        handle: { active: boolean };
        stage: { _cbs: Record<string, unknown[]> };
        MotionprLottie: { motionprLottie: { isActive(): boolean } };
      };
      return {
        active: w.handle.active,
        any: w.MotionprLottie.motionprLottie.isActive(),
        // The page's own listener is the only one.
        listeners: w.stage._cbs["enterFrame"]!.length,
      };
    });
    expect(state).toEqual({ active: false, any: false, listeners: 1 });
    await page.close();
  });

  it("removes its listeners on dispose, and explains what it was not given", async () => {
    const context = await h.browser.newContext();
    await context.addInitScript({ content: AGENT_SOURCE });
    const page = await context.newPage();
    await page.goto(`${h.server.url}/lottie.html`);
    const result = await page.evaluate(async () => {
      // An animation loaded after register() is found on the next frame.
      for (let i = 0; i < 2; i++) await new Promise((done) => requestAnimationFrame(done));
      interface Handle {
        active: boolean;
        dispose(): void;
      }
      const w = window as unknown as {
        handle: Handle;
        lottie: unknown;
        stage: { _cbs: Record<string, unknown[]> };
        MotionprLottie: {
          motionprLottie: {
            attach(a: unknown): Handle;
            register(l: unknown): Handle;
            isActive(): boolean;
          };
        };
      };
      const { motionprLottie } = w.MotionprLottie;
      const listeners = () => w.stage._cbs["enterFrame"]?.length ?? 0;
      const counts = [listeners()];
      const again = motionprLottie.attach(w.stage);
      counts.push(listeners());
      // Still listed by the registered player, still attached by hand, then neither.
      again.dispose();
      counts.push(listeners());
      const second = motionprLottie.attach(w.stage);
      w.handle.dispose();
      counts.push(listeners());
      second.dispose();
      counts.push(listeners());
      const message = (run: () => unknown) => {
        try {
          run();
          return "";
        } catch (error) {
          return String(error);
        }
      };
      return {
        counts,
        active: [w.handle.active, motionprLottie.isActive()],
        errors: [
          message(() => motionprLottie.register({})),
          message(() => motionprLottie.attach(w.lottie)),
        ],
      };
    });
    expect(result.counts).toEqual([2, 2, 2, 2, 1]);
    expect(result.active).toEqual([false, false]);
    expect(result.errors[0]).toContain("expects the lottie-web player");
    expect(result.errors[1]).toContain("expects a lottie-web animation");
    await context.close();
  });
});

describe("adapter conformance suite (adapter protocol 2)", () => {
  it("passes every check that applies to the Lottie adapter", async () => {
    const report = await checkAdapter({
      page: `${h.server.url}/conformance.html`,
      browser: h.browser,
    });
    expect(report.adapter).toMatchObject({ name: "lottie", protocol: 2 });
    expect(report.passed, JSON.stringify(report.checks, null, 1)).toBe(true);
    // What moves is inside the picture: no CSS property of the element changes.
    const warnings = report.checks.filter((c) => c.status === "warn");
    expect(warnings.map((c) => c.id)).toEqual(["animations"]);
    expect(warnings[0]!.details.every((d) => d.includes("properties is empty"))).toBe(true);
  });
});
