import { mkdtemp, readFile, readdir, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  absorbPartialCapture,
  accessibilityCounts,
  captureBundleSchema,
  describeSelection,
  mergeShardBundles,
  orderShards,
  parseShard,
  readCaptureBundle,
  referencedAssets,
  selectionCovers,
  shardRange,
  writeCombinedCapture,
  type AccessibilityFinding,
  type AccessibilityResult,
  type CaptureBundle,
  type CapturePart,
} from "../src/index.ts";
import { bundle, checkpoint, scenario } from "../../comparison/tests/helpers.ts";

const KEYS = ["a", "b", "c", "d", "e"];

function asset(id: string) {
  return { file: `assets/${id}`, format: "png" as const, width: 1, height: 1, bytes: 1 };
}

/** A capture of some scenarios, each with one checkpoint whose screenshot is `<id>.png`. */
function capture(ids: string[], over: Partial<CaptureBundle> = {}): CaptureBundle {
  return bundle(
    ids.map((id) => scenario(id, [checkpoint("done", [], { screenshot: `${id}-shot.png` })])),
    {
      assets: Object.fromEntries(ids.map((id) => [`${id}-shot.png`, asset(`${id}-shot.png`)])),
      ...over,
    },
  );
}

/** A reduced-motion audit of some scenarios, with one finding per entry of `findings`. */
function audit(
  ids: string[],
  findings: AccessibilityFinding["severity"][],
  over: Partial<AccessibilityResult> = {},
): AccessibilityResult {
  const list = findings.map((severity, i): AccessibilityFinding => ({
    rule: "large-translation",
    severity,
    wcag: "2.3.3",
    scenario: `${ids[i % ids.length]}@default`,
    checkpoint: "done",
    element: `test-id:el-${i}`,
    animations: [`test-id:el-${i}::css-transition::transform`],
    properties: ["transform"],
    distance: 100,
    speed: 400,
    duration: 300,
    fullMotion: null,
    value: "moves 100px",
    allowed: "at most 48px",
    message: `el-${i} still moves 100px`,
  }));
  return {
    status: "passed",
    failOn: "warning",
    rules: ["large-translation", "zoom"],
    thresholds: { maxDistance: 48, maxScaleChange: 0.2, maxLoopDuration: 5000 },
    checked: {
      scenarios: ids.length,
      checkpoints: ids.length,
      animations: ids.length * 2,
      fullMotionAnimations: ids.length * 3,
      scrollers: 1,
    },
    failedScenarios: [],
    counts: accessibilityCounts(list),
    findings: list,
    ...over,
  };
}

function shard(index: number, total: number, over: Partial<CaptureBundle> = {}): CapturePart {
  const [start, end] = shardRange(KEYS.length, index, total);
  const ids = KEYS.slice(start, end);
  return {
    dir: `/shards/${index}`,
    bundle: capture(ids, {
      id: `shard-${index}`,
      createdAt: `2026-12-05T00:00:0${index}.000Z`,
      selection: { shard: { index, total, keys: ids.map((id) => `${id}@default`) } },
      diagnostics: [
        { level: "info", code: "COARSE_TIMERS", message: "same everywhere" },
        { level: "info", code: "ONLY", message: `shard ${index}` },
      ],
      ...over,
    }),
  };
}

describe("shards", () => {
  it("parses --shard and refuses anything else", () => {
    expect(parseShard("2/4")).toEqual({ index: 2, total: 4 });
    expect(parseShard(" 1 / 1 ")).toEqual({ index: 1, total: 1 });
    for (const bad of ["0/4", "5/4", "2", "a/b", "2/0", "-1/3", "1.5/3"])
      expect(() => parseShard(bad), bad).toThrow(/Invalid --shard/);
  });

  it("splits runs into contiguous blocks that add up to the serial run", () => {
    for (const count of [0, 1, 5, 7, 12]) {
      for (const total of [1, 2, 3, 4, 8]) {
        const blocks = Array.from({ length: total }, (_, i) => shardRange(count, i + 1, total));
        expect(blocks[0]![0]).toBe(0);
        expect(blocks.at(-1)![1]).toBe(count);
        for (let i = 1; i < total; i++) expect(blocks[i]![0]).toBe(blocks[i - 1]![1]);
        const sizes = blocks.map(([a, b]) => b - a);
        expect(Math.max(...sizes) - Math.min(...sizes)).toBeLessThanOrEqual(1);
        expect([...sizes].sort((a, b) => b - a)).toEqual(sizes); // the first shards take more
      }
    }
  });

  it("covers only the scenario runs the shard made, and says which shard it is", () => {
    const selection = {
      scenarios: ["menu-*"],
      shard: { index: 2, total: 3, keys: ["menu-b@mobile"] },
    };
    expect(selectionCovers(selection, { id: "menu-b", viewport: { name: "mobile" } })).toBe(true);
    expect(selectionCovers(selection, { id: "menu-b", viewport: { name: "desktop" } })).toBe(false);
    expect(selectionCovers(selection, { id: "menu-a", viewport: { name: "mobile" } })).toBe(false);
    expect(describeSelection(selection)).toBe("--scenario menu-* --shard 2/3");
    expect(captureBundleSchema.shape.selection.parse(selection)).toEqual(selection);
  });
});

describe("mergeShardBundles", () => {
  it("puts the shards back in run order, whatever order they are given in", () => {
    const parts = [shard(3, 3), shard(1, 3), shard(2, 3)];
    const merged = mergeShardBundles(parts, "merged");
    expect(merged.id).toBe("merged");
    expect(merged.scenarios.map((s) => s.id)).toEqual(KEYS);
    expect(Object.keys(merged.assets).sort()).toEqual(KEYS.map((k) => `${k}-shot.png`));
    expect(merged.selection).toBeUndefined();
    expect(merged.createdAt).toBe("2026-12-05T00:00:01.000Z");
    expect(merged.diagnostics.map((d) => d.message)).toEqual([
      "same everywhere",
      "shard 1",
      "shard 2",
      "shard 3",
    ]);
    expect(() => captureBundleSchema.parse(merged)).not.toThrow();
  });

  it("keeps the filters the shards share, without the shard", () => {
    const parts = [1, 2].map((i) => {
      const part = shard(i, 2);
      part.bundle.selection = { ...part.bundle.selection, viewports: ["mobile"] };
      return part;
    });
    expect(mergeShardBundles(parts).selection).toEqual({ viewports: ["mobile"] });
  });

  it("adds up the reduced-motion audits of the shards, in run order", () => {
    // Shard 2 found a warning (failOn: warning) but says passed: the merge decides again.
    const parts = [
      shard(2, 2, { accessibility: audit(["d", "e"], ["warning"], { failedScenarios: ["e"] }) }),
      shard(1, 2, { accessibility: audit(["a", "b", "c"], ["info", "info"]) }),
    ];
    const merged = mergeShardBundles(parts).accessibility!;
    expect(merged.findings.map((f) => f.scenario)).toEqual(["a@default", "b@default", "d@default"]);
    expect(merged.status).toBe("failed");
    expect(merged.counts).toEqual({ critical: 0, warning: 1, info: 2 });
    expect(merged.checked).toEqual({
      scenarios: 5,
      checkpoints: 5,
      animations: 10,
      fullMotionAnimations: 15,
      scrollers: 2,
    });
    expect(merged.failedScenarios).toEqual(["e"]);
    expect(merged.rules).toEqual(["large-translation", "zoom"]);
    expect(() => captureBundleSchema.parse(mergeShardBundles(parts))).not.toThrow();
  });

  it("merges audits with and without a full-motion capture, and leaves none out of none", () => {
    const parts = [
      shard(1, 2, { accessibility: audit(["a", "b", "c"], []) }),
      shard(2, 2, {
        accessibility: audit(["d", "e"], [], {
          checked: {
            scenarios: 2,
            checkpoints: 2,
            animations: 4,
            fullMotionAnimations: null,
            scrollers: 0,
          },
        }),
      }),
    ];
    const merged = mergeShardBundles(parts).accessibility!;
    expect(merged.status).toBe("passed");
    expect(merged.checked.fullMotionAnimations).toBeNull();
    // A first shard's audit is not carried over when no shard audited.
    const plain = mergeShardBundles([shard(1, 2), shard(2, 2)]);
    expect(plain).not.toHaveProperty("accessibility");
  });

  it("merges a shard that ran nothing (more shards than runs)", () => {
    const empty: CapturePart = {
      dir: "/shards/2",
      bundle: capture([], { selection: { shard: { index: 2, total: 2, keys: [] } } }),
    };
    const one: CapturePart = {
      dir: "/shards/1",
      bundle: capture(["a"], { selection: { shard: { index: 1, total: 2, keys: ["a@default"] } } }),
    };
    expect(mergeShardBundles([empty, one]).scenarios.map((s) => s.key)).toEqual(["a@default"]);
  });

  it("refuses captures that are not the shards of one run", () => {
    const expectRefused = (parts: CapturePart[], message: RegExp) =>
      expect(() => orderShards(parts)).toThrow(
        expect.objectContaining({ code: "MERGE_FAILED", message: expect.stringMatching(message) }),
      );
    expectRefused([], /No captures/);
    expectRefused([{ dir: "/full", bundle: capture(KEYS) }], /is not a shard/);
    expectRefused([shard(1, 3), shard(2, 3)], /Missing shard 3\/3/);
    expectRefused([shard(1, 2), shard(1, 2), shard(2, 2)], /Shard 1\/2 is given twice/);
    expectRefused([shard(1, 2), shard(2, 3)], /shard count: 2 vs 3/);
    expectRefused([shard(1, 2), shard(2, 2, { configHash: "other" })], /config \(configHash\)/);
    const firefox = shard(2, 2);
    firefox.bundle.environment.browser = { ...firefox.bundle.environment.browser, name: "firefox" };
    expectRefused([shard(1, 2), firefox], /browser: chromium vs firefox/);
    const newer = shard(2, 2);
    newer.bundle.environment.browser = { ...newer.bundle.environment.browser, version: "159" };
    expectRefused([shard(1, 2), newer], /browser version: 158 vs 159/);
    const filtered = shard(2, 2);
    filtered.bundle.selection = { ...filtered.bundle.selection, scenarios: ["a"] };
    expectRefused([shard(1, 2), filtered], /filters: none vs --scenario a/);
    const commit = (c: string, i: number) =>
      shard(i, 2, { project: { name: "test", git: { commit: c } } });
    expectRefused([commit("aaa", 1), commit("bbb", 2)], /commit: aaa vs bbb/);
    const overlap = shard(2, 2);
    overlap.bundle.scenarios.push(shard(1, 2).bundle.scenarios[0]!);
    expectRefused([shard(1, 2), overlap], /Scenario a@default is in two shards/);
  });
});

describe("absorbPartialCapture", () => {
  const baseline = capture(["a", "b", "c"], { id: "base" });

  it("replaces the scenarios the capture selected and keeps the others", () => {
    const partial = capture(["b", "x"], {
      id: "new",
      selection: { scenarios: ["b", "x", "c"] },
    });
    partial.assets["b-shot.png"] = asset("b-shot.png");
    const {
      bundle: merged,
      replaced,
      added,
      kept,
      removed,
    } = absorbPartialCapture(baseline, partial);
    expect(merged.id).toBe("new");
    expect(merged.scenarios.map((s) => s.id)).toEqual(["a", "b", "x"]);
    expect(merged.scenarios[1]).toBe(partial.scenarios[0]);
    expect({ replaced, added, kept, removed }).toEqual({
      replaced: ["b@default"],
      added: ["x@default"],
      kept: ["a@default"],
      removed: ["c@default"],
    });
    expect(merged.selection).toBeUndefined();
    // c's screenshot is no longer referenced.
    expect(Object.keys(merged.assets).sort()).toEqual(["a-shot.png", "b-shot.png", "x-shot.png"]);
  });

  it("keeps no reduced-motion audit: neither side's covers the combined scenarios", () => {
    const withAudit = { ...baseline, accessibility: audit(["a", "b", "c"], ["warning"]) };
    const partial = capture(["b"], {
      selection: { scenarios: ["b"] },
      accessibility: audit(["b"], []),
    });
    const { bundle: merged } = absorbPartialCapture(withAudit, partial);
    expect(merged).not.toHaveProperty("accessibility");
    expect(partial.accessibility).toBeDefined();
  });

  it("takes a shard's keys as its selection", () => {
    const partial = capture(["c"], {
      selection: { shard: { index: 2, total: 2, keys: ["c@default"] } },
    });
    expect(absorbPartialCapture(baseline, partial).kept).toEqual(["a@default", "b@default"]);
  });

  it("refuses to mix captures that are not comparable", () => {
    const partial = capture(["b"], { selection: { scenarios: ["b"] }, configHash: "changed" });
    expect(() => absorbPartialCapture(baseline, partial)).toThrow(
      expect.objectContaining({
        code: "CAPTURE_PARTIAL",
        message: expect.stringContaining("config (configHash): h vs changed"),
      }),
    );
  });
});

describe("writeCombinedCapture", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "motionpr-merge-"));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("copies every asset from the capture that has it and writes a valid capture", async () => {
    const parts = await Promise.all(
      [shard(1, 2), shard(2, 2)].map(async (part) => {
        const at = join(dir, part.bundle.id);
        await mkdir(join(at, "assets"), { recursive: true });
        for (const [id, a] of Object.entries(part.bundle.assets))
          await writeFile(join(at, a.file), id);
        return { ...part, dir: at };
      }),
    );
    const merged = mergeShardBundles(parts, "merged");
    const out = join(dir, "out", "merged");
    await writeCombinedCapture(out, merged, parts);
    expect((await readCaptureBundle(out)).scenarios.map((s) => s.id)).toEqual(KEYS);
    expect((await readdir(join(out, "assets"))).sort()).toEqual(KEYS.map((k) => `${k}-shot.png`));
    expect(await readFile(join(out, "assets", "d-shot.png"), "utf8")).toBe("d-shot.png");
    expect(referencedAssets(merged)).toHaveLength(KEYS.length);
    // Replacing an existing directory leaves no staging or backup directory behind.
    await writeCombinedCapture(out, merged, parts);
    expect(await readdir(join(dir, "out"))).toEqual(["merged"]);
  });
});
