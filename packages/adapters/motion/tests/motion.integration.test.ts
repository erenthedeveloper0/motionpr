import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  resolveConfig,
  type AnimationRecord,
  type CaptureBundle,
  type Checkpoint,
} from "@motionpr/core";
import { AGENT_SOURCE, checkAdapter } from "@motionpr/capture";
import { compareCaptures } from "@motionpr/comparison";
import { startHarness, type Harness } from "./harness.ts";

let h: Harness;
beforeAll(async () => {
  h = await startHarness();
});
afterAll(async () => {
  await h?.close();
});

const click = (id: string) => [
  { type: "click", selector: `[data-testid=${id}]` },
  { type: "capture", label: id },
];

function checkpoint(bundle: CaptureBundle): Checkpoint {
  const scenario = bundle.scenarios[0]!;
  expect(scenario.status, scenario.error?.message).toBe("passed");
  return scenario.checkpoints[0]!;
}

const find = (records: AnimationRecord[], key: string, name?: string) => {
  const r = records.find((a) => a.element.key === key && (name === undefined || a.name === name));
  if (!r) throw new Error(`no record for ${key}: ${records.map((a) => a.id).join(", ")}`);
  return r;
};

const px = (r: AnimationRecord, property: string) =>
  r.samples.map((s) => Number.parseFloat(s.values[property] ?? "NaN"));

async function compare(path: string, id: string) {
  const baseline = await h.capture(path, click(id));
  const candidate = await h.capture(`${path}?variant=candidate`, click(id));
  const config = resolveConfig({ baseURL: h.server.url, scenarios: [{ id: "x" }] }).comparison;
  return compareCaptures({
    baseline: { bundle: baseline, dir: join(h.root, "unused") },
    candidate: { bundle: candidate, dir: join(h.root, "unused") },
    config: { ...config, visual: { ...config.visual, enabled: false } },
  });
}

async function twice(path: string, id: string) {
  const baseline = await h.capture(path, click(id));
  const candidate = await h.capture(path, click(id));
  const config = resolveConfig({ baseURL: h.server.url, scenarios: [{ id: "x" }] }).comparison;
  return compareCaptures({
    baseline: { bundle: baseline, dir: join(h.root, "unused") },
    candidate: { bundle: candidate, dir: join(h.root, "unused") },
    config: { ...config, visual: { ...config.visual, enabled: false } },
  });
}

const changesOf = (result: Awaited<ReturnType<typeof compare>>, key: string) =>
  result.scenarios[0]!.checkpoints[0]!.animations.find((a) => a.key.startsWith(key))?.changes ?? [];

describe("Motion adapter: records (real Motion 15)", () => {
  it("records a spring on Motion's frame loop with its declared and derived spring", async () => {
    const cp = checkpoint(await h.capture("/motion.html", click("spring-js")));
    expect(cp.animations).toHaveLength(1);
    const r = find(cp.animations, "test-id:width-box", "width");
    expect(r).toMatchObject({ type: "custom", source: "motion", driver: "javascript" });
    expect(r.properties.map((p) => p.property)).toEqual(["width"]);
    expect(r.timing.easing).toMatchObject({
      value: "spring(stiffness 300, damping 15)",
      kind: "custom",
      samplesSource: "exact",
    });
    expect(r.spring).toMatchObject({
      declared: { stiffness: 300, damping: 15 },
      from: 80,
      to: 240,
      mass: 1,
      durationBased: false,
      oscillations: 2,
    });
    expect(r.spring!.dampingRatio).toBeCloseTo(0.433, 3);
    expect(r.spring!.overshoot).toBeCloseTo(0.221, 2);
    expect(r.spring!.settleTime).toBeGreaterThan(700);
    expect(r.provenance).toMatchObject({ duration: "inferred", startTime: "observed" });
    expect(r.completeness.status).toBe("complete");
    const widths = px(r, "width");
    expect(widths[0]).toBeCloseTo(80, 0);
    expect(widths.at(-1)).toBeCloseTo(240, 0);
    // It overshoots: some frame is wider than the target.
    expect(Math.max(...widths)).toBeGreaterThan(250);
  });

  it("claims the Web Animation Motion composes transforms into, with its spring", async () => {
    const cp = checkpoint(await h.capture("/motion.html", click("spring-waapi")));
    // Motion's support check for linear() (a detached element) is not recorded.
    expect(cp.animations.map((a) => a.id)).toEqual(["test-id:slide-box::web-animation::x"]);
    const r = cp.animations[0]!;
    expect(r).toMatchObject({ type: "web-animation", source: "motion", driver: "waapi" });
    expect(r.timing.easing.value).toMatch(/^linear\(/);
    expect(r.spring).toMatchObject({
      declared: { bounce: 0.25, visualDuration: 400 },
      from: 0,
      to: 200,
    });
    expect(r.spring!.dampingRatio).toBeCloseTo(0.75, 3);
    expect(r.spring!.overshoot).toBeGreaterThan(0.01);
    expect(r.meta).toMatchObject({ motionValues: "x" });
    expect(r.samples.at(-1)!.numeric.translateX).toBeCloseTo(200, 0);
    expect(cp.diagnostics.filter((d) => d.code === "LOW_CONFIDENCE_IDENTITY")).toEqual([]);
  });

  it("records a tween with Motion's easing, sampled from its own generator", async () => {
    const cp = checkpoint(await h.capture("/motion.html", click("tween")));
    const r = find(cp.animations, "test-id:tween-box", "height");
    expect(r.spring).toBeUndefined();
    expect(r.timing).toMatchObject({ duration: 400, delay: 0, iterations: 1 });
    expect(r.timing.easing).toMatchObject({ value: "easeOut", samplesSource: "sampled" });
    const samples = r.timing.easing.samples!;
    expect(samples).toHaveLength(65);
    expect(samples[0]).toBe(0);
    expect(samples.at(-1)).toBe(1);
    // easeOut is ahead of linear at mid-time.
    expect(samples[32]!).toBeGreaterThan(0.6);
    expect(px(r, "height").at(-1)).toBeCloseTo(80, 0);
  });

  it("records each staggered target with its delay, as one group", async () => {
    const cp = checkpoint(await h.capture("/motion.html", click("stagger")));
    const items = [1, 2, 3].map((i) => find(cp.animations, `test-id:item-${i}`));
    expect(items.map((r) => r.timing.delay)).toEqual([0, 80, 160]);
    expect(new Set(items.map((r) => r.group)).size).toBe(1);
    expect(items[0]!.group).toMatch(/^motion:/);
    expect(items.every((r) => r.spring?.declared.stiffness === 400)).toBe(true);
  });

  it("records an endless loop and replays one alternating iteration", async () => {
    const cp = checkpoint(await h.capture("/motion.html", click("loop")));
    const r = find(cp.animations, "test-id:loop-box", "width");
    expect(r.timing).toMatchObject({ iterations: "infinite", direction: "alternate" });
    expect(r.meta).toMatchObject({ repeatType: "reverse" });
    const widths = px(r, "width");
    expect(widths[0]).toBeCloseTo(40, 0);
    expect(Math.max(...widths)).toBeGreaterThan(100);
  });

  it("records a value without an element as timing only, with a stable key", async () => {
    const cp = checkpoint(await h.capture("/motion.html", click("value")));
    const r = find(cp.animations, "adapter:motion:value:value");
    expect(r.completeness.status).toBe("metadata-only");
    expect(r.timing.duration).toBe(300);
  });

  it("records the initial velocity a spring starts with", async () => {
    const cp = checkpoint(await h.capture("/motion.html", click("velocity")));
    const r = find(cp.animations, "test-id:velocity-box", "width");
    expect(r.spring).toMatchObject({ declared: { velocity: 1200 }, initialVelocity: 10 });
  });

  it("records motion components and a layout animation from its start and end boxes", async () => {
    const cp = checkpoint(await h.capture("/react.html", click("toggle")));
    const width = find(cp.animations, "test-id:card", "width");
    expect(width.spring).toMatchObject({ declared: { stiffness: 200, damping: 20 }, to: 200 });
    const color = find(cp.animations, "test-id:card", "backgroundColor");
    expect(color.properties.map((p) => p.property)).toEqual(["background-color"]);
    // A colour springs over 0..100, like Motion does.
    expect(color.spring).toMatchObject({ from: null, to: null });
    expect(color.samples.at(-1)!.values["background-color"]).toBe("rgb(0, 0, 255)");
    const layout = find(cp.animations, "test-id:panel", "layout");
    expect(layout.spring).toMatchObject({ declared: { bounce: 0.2, visualDuration: 400 } });
    expect(layout.completeness.status, layout.completeness.reasons.join(" ")).toBe("complete");
    const [x0, , w0] = String(layout.meta.fromBox).split(",").map(Number);
    const [x1, , w1] = String(layout.meta.toBox).split(",").map(Number);
    expect([x0, w0, x1, w1]).toEqual([0, 100, 100, 300]);
    const first = layout.samples[0]!.box!;
    const last = layout.samples.at(-1)!.box!;
    expect(first.x).toBeCloseTo(0, 0);
    expect(first.width).toBeCloseTo(100, 0);
    expect(last.x).toBeCloseTo(100, 0);
    expect(last.width).toBeCloseTo(300, 0);
    // No record for the layout animation's progress value.
    expect(cp.animations.filter((a) => a.element.method === "adapter")).toEqual([]);
  });
});

describe("Motion adapter: comparison", () => {
  it("names a spring that now overshoots more and settles later as a spring change", async () => {
    const result = await compare("/motion.html", "spring-js");
    const changes = changesOf(result, "test-id:width-box");
    const spring = changes.filter((c) => c.rule === "spring");
    expect(spring.map((c) => c.kind).sort()).toEqual(["duration", "easing"]);
    const overshoot = spring.find((c) => c.kind === "easing")!;
    expect(overshoot.message).toMatch(/^Spring overshoot 22\.1% → \d+(\.\d)?% of the distance/);
    expect(overshoot.message).toContain("damping 15 → 8");
    expect(overshoot.severity).toBe("warning");
    expect(spring.find((c) => c.kind === "duration")!.message).toMatch(
      /^Spring settles \d+ms later/,
    );
    // Not also reported as an easing curve or a duration that moved.
    expect(changes.filter((c) => c.rule === "easing" || c.rule === "duration")).toEqual([]);
  });

  it("compares a spring Motion runs on the Web Animations API as a spring", async () => {
    const result = await compare("/motion.html", "spring-waapi");
    const changes = changesOf(result, "test-id:slide-box");
    const overshoot = changes.find((c) => c.rule === "spring" && c.kind === "easing");
    expect(overshoot?.message).toContain("bounce 0.25 → 0.5");
    expect(changes.filter((c) => c.rule === "easing" || c.rule === "duration")).toEqual([]);
  });

  it("names a spring that starts with another velocity", async () => {
    const result = await compare("/motion.html", "velocity");
    const changes = changesOf(result, "test-id:velocity-box");
    expect(changes.find((c) => c.rule === "spring" && c.unit === "×distance/s")).toMatchObject({
      before: 10,
      after: 0,
      severity: "warning",
    });
  });

  it("compares a layout animation's spring", async () => {
    const result = await compare("/react.html", "toggle");
    const changes = changesOf(result, "test-id:panel");
    expect(changes.find((c) => c.rule === "spring")?.message).toContain("bounce 0.2 → 0.45");
    const card = changesOf(result, "test-id:card::custom::width");
    expect(card.find((c) => c.rule === "spring")?.message).toContain("damping 20 → 10");
  });

  it("reports a changed tween as duration and easing, not as a spring", async () => {
    const result = await compare("/motion.html", "tween");
    const changes = changesOf(result, "test-id:tween-box");
    expect(changes.find((c) => c.kind === "duration")).toMatchObject({ before: 400, after: 600 });
    expect(changes.find((c) => c.kind === "easing")?.message).toMatch(/^Easing easeOut → easeIn/);
    expect(changes.filter((c) => c.rule === "spring")).toEqual([]);
  });

  it("finds no differences between two runs of the same version", async () => {
    for (const [path, id] of [
      ["/motion.html", "spring-js"],
      ["/motion.html", "spring-waapi"],
      ["/motion.html", "stagger"],
      ["/react.html", "toggle"],
    ] as const) {
      const result = await twice(path, id);
      expect(result.differences, `${path} ${id}`).toEqual([]);
    }
  });
});

describe("Motion adapter: safety and lifecycle", () => {
  it("is inert without a MotionPR agent and leaves Motion's inspector hook alone", async () => {
    const page = await h.browser.newPage();
    await page.goto(`${h.server.url}/motion.html`);
    const state = await page.evaluate(() => ({
      active: (window as unknown as { motionpr: { active: boolean } }).motionpr.active,
      hook: typeof (globalThis as { __MOTION_INSPECT__?: unknown }).__MOTION_INSPECT__,
    }));
    expect(state).toEqual({ active: false, hook: "undefined" });
    await page.close();
  });

  for (const [path, id, element] of [
    ["/motion.html", "spring-js", "width-box"],
    ["/react.html", "toggle", "card"],
  ] as const) {
    it(`never fires callbacks during replay and restores the page (${path})`, async () => {
      const context = await h.browser.newContext();
      await context.addInitScript({ content: AGENT_SOURCE });
      const page = await context.newPage();
      await page.goto(`${h.server.url}${path}`);
      await page.click(`[data-testid=${id}]`);
      await page.evaluate(() => window.__MOTIONPR_AGENT__!.waitForSettle(5000, 120));
      const read = () =>
        page.evaluate((testId) => {
          const el = document.querySelector(`[data-testid=${testId}]`)!;
          const panel = document.querySelector("[data-testid=panel]");
          return {
            calls: { ...(window as unknown as { calls: Record<string, number> }).calls },
            width: getComputedStyle(el).width,
            panel: panel ? getComputedStyle(panel).transform : null,
          };
        }, element);
      const before = await read();
      expect(before.calls["update"]).toBeGreaterThan(3);
      await page.evaluate(() => {
        const agent = window.__MOTIONPR_AGENT__!;
        agent.collect();
        agent.beginReplay();
        for (const t of [0, 300, 120, 50]) agent.seek(t);
        agent.sample(8);
        agent.endReplay();
      });
      await page.waitForTimeout(150);
      expect(await read()).toEqual(before);
      // Motion still animates normally afterwards.
      await page.click(`[data-testid=${id}]`);
      await page.evaluate(() => window.__MOTIONPR_AGENT__!.waitForSettle(5000, 120));
      expect((await read()).calls["complete"]).toBe(before.calls["complete"]! + 1);
      await context.close();
    });
  }

  it("chains an inspector that was there and gives it back on dispose", async () => {
    const context = await h.browser.newContext();
    await context.addInitScript({ content: AGENT_SOURCE });
    const page = await context.newPage();
    await page.goto(`${h.server.url}/motion.html`);
    const result = await page.evaluate(async () => {
      const g = globalThis as { __MOTION_INSPECT__?: (r: unknown) => void };
      const w = window as unknown as {
        motionpr: { dispose(): void };
        MotionprMotion: {
          createMotionInstrumentation(): { active: boolean; dispose(): void };
        };
        Motion: { animate(el: Element, v: unknown, o: unknown): unknown };
      };
      w.motionpr.dispose();
      const seen: string[] = [];
      const mine = (r: unknown) => seen.push((r as { kind: string }).kind);
      g.__MOTION_INSPECT__ = mine;
      const handle = w.MotionprMotion.createMotionInstrumentation();
      w.Motion.animate(
        document.querySelector("[data-testid=tween-box]")!,
        { height: 60 },
        {
          duration: 0.05,
        },
      );
      await new Promise((r) => setTimeout(r, 200));
      const chained = g.__MOTION_INSPECT__ !== mine;
      handle.dispose();
      return { seen: seen.length, chained, restored: g.__MOTION_INSPECT__ === mine };
    });
    expect(result).toEqual({ seen: 1, chained: true, restored: true });
    await context.close();
  });

  it("reports its health in the capture's adapter table", async () => {
    const bundle = await h.capture("/motion.html", click("tween"));
    const status = bundle.scenarios[0]!.adapters.find((a) => a.id === "motion")!;
    expect(status).toMatchObject({
      status: "active",
      protocol: 2,
      versionStatus: "unknown",
      supportedRange: ">=15.0.0 <16.0.0",
      capabilities: ["animations", "replay", "waapi-claims"],
    });
    expect(status.diagnostics.map((d) => d.code)).toEqual(["MOTION_VERSION_UNKNOWN"]);
  });
});

describe("adapter conformance suite (adapter protocol 2)", () => {
  // Its page starts a spring, a stagger, an endless loop and a composed WAAPI spring on load,
  // and passes Motion's version from motion/package.json.
  it("passes every check that applies to the motion adapter", async () => {
    const report = await checkAdapter({
      page: `${h.server.url}/conformance.html`,
      browser: h.browser,
    });
    expect(report.adapter).toMatchObject({ name: "motion", protocol: 2 });
    expect(report.adapter?.version).toMatch(/^15\./);
    expect(
      report.checks.filter((c) => c.status === "fail" || c.status === "warn"),
      JSON.stringify(report.checks, null, 1),
    ).toEqual([]);
    expect(report.passed).toBe(true);
  });
});
