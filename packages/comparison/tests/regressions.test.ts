/**
 * Regression tests for issues found while capturing the demo app. Each test names the problem it
 * guards against. (Capture-side regressions live in packages/capture/tests/*.integration.test.ts:
 * finished-then-cancelled animations, reversed GSAP windows, fill values in error logs,
 * fill-forwards originals leaking into replay.)
 */
import { describe, expect, it } from "vitest";
import { compareCaptures, compareMatchedAnimation, matchAnimations } from "../src/index.ts";
import { anim, bundle, checkpoint, config, scenario } from "./helpers.ts";

const pair = (b: ReturnType<typeof anim>, c: ReturnType<typeof anim>) =>
  compareMatchedAnimation(
    { baseline: b, candidate: c, method: "exact", confidence: "high", notes: [] },
    config(),
  );

describe("regressions", () => {
  it("a delay added to a zero-delay animation is judged against its duration (was: always critical)", () => {
    const cmp = pair(anim({ duration: 380, delay: 0 }), anim({ duration: 380, delay: 120 }));
    expect(cmp.changes.find((c) => c.kind === "delay")!.severity).toBe("warning");
  });

  it("does not attribute an animated ancestor's movement to an opacity transition (was: 14 false warnings on nav links)", () => {
    const b = anim({
      type: "css-transition",
      name: "opacity",
      props: ["opacity"],
      translateX: [0, 0],
      opacity: [0, 1],
    });
    const c = anim({
      type: "css-transition",
      name: "opacity",
      props: ["opacity"],
      translateX: [0, 0],
      opacity: [0, 1],
    });
    // Same own values, but the box ends 117px away because the parent panel moves slower.
    for (const s of c.samples) s.box = { ...s.box!, x: s.box!.x + 117 };
    expect(pair(b, c).changes).toEqual([]);
  });

  it("still reports geometry changes for layout-property animations", () => {
    const b = anim({
      type: "css-transition",
      name: "height",
      props: ["height"],
      translateX: [0, 0],
    });
    const c = anim({
      type: "css-transition",
      name: "height",
      props: ["height"],
      translateX: [0, 0],
    });
    c.samples.at(-1)!.box = { ...c.samples.at(-1)!.box!, height: 160 };
    expect(pair(b, c).changes.map((x) => x.kind)).toContain("size");
  });

  it("does not fuzzy-match unrelated unlabeled elements that both animate transform (was: removed+added shown as changed)", () => {
    const gone = anim({ key: "test-id:gone" });
    const fresh = anim({ key: "test-id:fresh" });
    gone.element.selector = "[data-testid=gone]";
    fresh.element.selector = "[data-testid=fresh]";
    const result = matchAnimations([gone], [fresh]);
    expect(result.matches).toEqual([]);
    expect(result.removed).toHaveLength(1);
    expect(result.added).toHaveLength(1);
  });

  it("does not report where a cancelled animation stopped as a regression (was: frames and samples depended on when a timer cancelled it)", () => {
    // The same build, cancelled 120 ms in by the app: under load the cancel ran later, so the
    // replayed path ends further along. Only declared timing is definite for such a record.
    const b = anim({ translateX: [0, 36], completeness: "partial" });
    const c = anim({ translateX: [0, 60], completeness: "partial" });
    b.meta = { ...b.meta, canceled: true };
    c.meta = { ...c.meta, canceled: true };
    const cmp = pair(b, c);
    const path = cmp.changes.filter((x) => x.kind === "trajectory");
    expect(path.length).toBeGreaterThan(0);
    expect(path.every((x) => x.severity === "uncertain")).toBe(true);
    expect(path[0]!.message).toContain("cancelled mid-way");
    expect(cmp.severity).toBe("uncertain");
    // A real timing change on a cancelled animation is still definite.
    const slower = anim({ duration: 800, translateX: [0, 36], completeness: "partial" });
    slower.meta = { ...slower.meta, canceled: true };
    expect(pair(b, slower).changes.find((x) => x.kind === "duration")!.severity).not.toBe(
      "uncertain",
    );
  });

  it("compares trigger latency only when both captures measured it from the same interaction (was: a 0.1 baseline measured from an earlier step)", async () => {
    const window = (step: number, type: "click" | "scroll", latency: number) => ({
      origin: "trigger" as const,
      trigger: { step, type, event: type },
      latency,
      end: 600,
      capped: false,
    });
    const run = async (b: ReturnType<typeof window>, c: ReturnType<typeof window>) =>
      compareCaptures({
        baseline: {
          dir: "/nonexistent",
          bundle: bundle([scenario("s", [checkpoint("x", [anim()], { window: b })])]),
        },
        candidate: {
          dir: "/nonexistent",
          bundle: bundle([scenario("s", [checkpoint("x", [anim()], { window: c })])]),
        },
        config: config(),
      });
    // 0.1 measured "scrollIntoView, waitForAnimations, click" from the scroll (step 0); 0.2 from
    // the click (step 2). Not comparable, so no "Motion begins … sooner" finding.
    const upgraded = await run(window(0, "scroll", 190), window(2, "click", 12));
    expect(upgraded.differences.filter((d) => /Motion begins/.test(d.title))).toEqual([]);
    expect(upgraded.scenarios[0]!.checkpoints[0]!.latency).toBeNull();
    // The same interaction still compares: a real 150 ms delay before the motion is reported.
    const slower = await run(window(2, "click", 12), window(2, "click", 162));
    expect(slower.differences.map((d) => `${d.severity}: ${d.title}`)).toContain(
      "warning: Motion begins 150ms later after the interaction",
    );
  });

  describe("a filtered capture against a complete baseline (was: every other scenario critical)", () => {
    const viewport = (name: string) => ({ name, width: 800, height: 600, deviceScaleFactor: 1 });
    const runs = (ids: string[], viewports = ["default"]) =>
      ids.flatMap((id) =>
        viewports.map((v) =>
          scenario(id, [checkpoint("open", [anim()])], {
            key: `${id}@${v}`,
            viewport: viewport(v),
          }),
        ),
      );
    const compare = (baseline: ReturnType<typeof bundle>, candidate: ReturnType<typeof bundle>) =>
      compareCaptures({
        baseline: { dir: "/nonexistent", bundle: baseline },
        candidate: { dir: "/nonexistent", bundle: candidate },
        config: config(),
      });

    it("compares `run -s menu` only with the baseline's menu scenarios", async () => {
      const result = await compare(
        bundle(runs(["menu", "cart", "checkout"])),
        bundle(runs(["menu"]), { selection: { scenarios: ["menu"] } }),
      );
      expect(result.summary.status).toBe("passed");
      expect(result.differences).toEqual([]);
      expect(result.scenarios.map((s) => `${s.key} ${s.status}`)).toEqual([
        "menu@default unchanged",
      ]);
      expect(result.summary.scenarios.removed).toBe(0);
      expect(result.diagnostics.find((d) => d.code === "PARTIAL_CAPTURE")?.message).toBe(
        "The current capture covers part of the scenarios (--scenario menu): 2 baseline scenarios outside it were not compared.",
      );
    });

    it("applies globs, comma lists and viewports the way the capture selected them", async () => {
      const result = await compare(
        bundle(runs(["checkout-a", "checkout-b", "menu"], ["desktop", "mobile"])),
        bundle(runs(["checkout-a", "checkout-b"], ["mobile"]), {
          selection: { scenarios: ["checkout-*, nothing"], viewports: ["mobile"] },
        }),
      );
      expect(result.scenarios.map((s) => s.key)).toEqual([
        "checkout-a@mobile",
        "checkout-b@mobile",
      ]);
      expect(result.differences).toEqual([]);
    });

    it("still reports a selected scenario the candidate did not capture as removed", async () => {
      const result = await compare(
        bundle(runs(["menu", "menu-mobile", "cart"])),
        bundle(runs(["menu"]), { selection: { scenarios: ["menu*"] } }),
      );
      expect(result.differences.map((d) => `${d.severity}: ${d.title}`)).toEqual([
        "critical: Scenario removed: menu-mobile",
      ]);
      expect(result.summary.status).toBe("failed");
    });

    it("compares a capture without a selection with the whole baseline, as before", async () => {
      const result = await compare(bundle(runs(["menu", "cart"])), bundle(runs(["menu"])));
      expect(result.differences.map((d) => d.title)).toEqual(["Scenario removed: cart"]);
      expect(result.diagnostics.some((d) => d.code === "PARTIAL_CAPTURE")).toBe(false);
    });
  });
});
