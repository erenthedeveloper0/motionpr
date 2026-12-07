/**
 * Putting captures together: the shards of one run (`motionpr merge`) into the capture a serial
 * run would have made, and a capture of some scenarios into an approved baseline
 * (`motionpr baseline accept` of a `--scenario` / `--shard` capture).
 */
import { randomBytes } from "node:crypto";
import { cp, mkdir, rename, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { mergeAccessibilityResults } from "./accessibility.ts";
import { stableStringify } from "./config/resolve.ts";
import { MotionprError } from "./errors.ts";
import type { CaptureBundle, Diagnostic } from "./schema/capture.ts";
import { describeSelection, selectionCovers, withoutShard } from "./selection.ts";
import { generateCaptureId, pathExists, writeCaptureBundle } from "./storage.ts";

export interface CapturePart {
  dir: string;
  bundle: CaptureBundle;
}

/** What has to be equal for two captures' scenarios to sit in one capture. */
const SAME: { label: string; of: (b: CaptureBundle) => unknown }[] = [
  { label: "MotionPR version", of: (b) => b.motionprVersion },
  { label: "config (configHash)", of: (b) => b.configHash },
  { label: "browser", of: (b) => b.environment.browser.name },
  { label: "browser version", of: (b) => b.environment.browser.version },
  { label: "browser channel", of: (b) => b.environment.browser.channel },
  { label: "headless mode", of: (b) => b.environment.browser.headless },
  { label: "platform", of: (b) => `${b.environment.platform}-${b.environment.arch}` },
  { label: "Playwright version", of: (b) => b.environment.playwright },
  { label: "capture settings", of: (b) => stableStringify(b.settings) },
  { label: "project", of: (b) => b.project.name },
];

function differences(a: CaptureBundle, b: CaptureBundle): string[] {
  return SAME.filter((s) => stableStringify(s.of(a)) !== stableStringify(s.of(b))).map(
    (s) => `${s.label}: ${String(s.of(a))} vs ${String(s.of(b))}`,
  );
}

function dedupe(diagnostics: readonly Diagnostic[]): Diagnostic[] {
  const seen = new Set<string>();
  return diagnostics.filter((d) => {
    const key = stableStringify(d);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Asset ids the scenarios of a bundle refer to. */
export function referencedAssets(bundle: Pick<CaptureBundle, "scenarios" | "assets">): string[] {
  const json = JSON.stringify(bundle.scenarios);
  return Object.keys(bundle.assets).filter((id) => json.includes(`"${id}"`));
}

/**
 * Checks that captures are the shards of one run, and returns them in shard order. Refuses
 * (`MERGE_FAILED`) captures that are not shards, shards of different runs (engine, browser
 * version, platform, config, MotionPR version, settings, filters or commit), a shard given twice
 * and missing shards.
 */
export function orderShards(parts: readonly CapturePart[]): CapturePart[] {
  if (parts.length === 0) throw new MotionprError("MERGE_FAILED", "No captures to merge.");
  for (const part of parts) {
    if (!part.bundle.selection?.shard)
      throw new MotionprError(
        "MERGE_FAILED",
        `Capture ${part.bundle.id} (${part.dir}) is not a shard.`,
        { hint: "Merge the captures of one run made with --shard <index>/<total>." },
      );
  }
  const first = parts[0]!.bundle;
  const total = first.selection!.shard!.total;
  const filters = stableStringify(withoutShard(first.selection) ?? null);
  for (const part of parts.slice(1)) {
    const b = part.bundle;
    const diff = differences(first, b);
    if (b.selection!.shard!.total !== total)
      diff.push(`shard count: ${total} vs ${b.selection!.shard!.total}`);
    if (stableStringify(withoutShard(b.selection) ?? null) !== filters)
      diff.push(
        `filters: ${describeSelection(withoutShard(first.selection) ?? {}) || "none"} vs ${describeSelection(withoutShard(b.selection) ?? {}) || "none"}`,
      );
    const commits = [first.project.git?.commit, b.project.git?.commit];
    if (commits[0] && commits[1] && commits[0] !== commits[1])
      diff.push(`commit: ${commits[0]} vs ${commits[1]}`);
    if (diff.length)
      throw new MotionprError(
        "MERGE_FAILED",
        `Captures ${first.id} and ${b.id} are not shards of one run (${diff.join("; ")}).`,
        {
          hint: "Every shard must capture the same commit with the same config, engine, browser build and platform, and the same --scenario / --viewport filters.",
        },
      );
  }
  const byIndex = new Map<number, CapturePart>();
  for (const part of parts) {
    const index = part.bundle.selection!.shard!.index;
    const other = byIndex.get(index);
    if (other)
      throw new MotionprError(
        "MERGE_FAILED",
        `Shard ${index}/${total} is given twice (${other.bundle.id} and ${part.bundle.id}).`,
      );
    byIndex.set(index, part);
  }
  const missing = Array.from({ length: total }, (_, i) => i + 1).filter((i) => !byIndex.has(i));
  if (missing.length)
    throw new MotionprError(
      "MERGE_FAILED",
      `Missing shard${missing.length === 1 ? "" : "s"} ${missing.map((i) => `${i}/${total}`).join(", ")}.`,
      {
        hint: "Merge every shard of the run; a run split with --shard i/N has N captures.",
      },
    );
  const ordered = [...byIndex.entries()].sort(([a], [b]) => a - b).map(([, part]) => part);
  const seen = new Map<string, string>();
  for (const part of ordered) {
    for (const s of part.bundle.scenarios) {
      const other = seen.get(s.key);
      if (other)
        throw new MotionprError(
          "MERGE_FAILED",
          `Scenario ${s.key} is in two shards (${other} and ${part.bundle.id}).`,
        );
      seen.set(s.key, part.bundle.id);
    }
  }
  return ordered;
}

/**
 * The capture a serial run would have made from the shards of a run: scenarios in run order,
 * every asset, bundle diagnostics once, the shared filters as its selection. The environment is
 * the first shard's.
 */
export function mergeShardBundles(parts: readonly CapturePart[], id?: string): CaptureBundle {
  const ordered = orderShards(parts);
  const first = ordered[0]!.bundle;
  const git = ordered.find((p) => p.bundle.project.git)?.bundle.project.git;
  const merged: CaptureBundle = {
    ...first,
    id: id ?? generateCaptureId(),
    createdAt: ordered.map((p) => p.bundle.createdAt).sort()[0]!,
    project: { ...first.project, ...(git ? { git } : {}) },
    scenarios: ordered.flatMap((p) => p.bundle.scenarios),
    assets: Object.assign({}, ...ordered.map((p) => p.bundle.assets)) as CaptureBundle["assets"],
    diagnostics: dedupe(ordered.flatMap((p) => p.bundle.diagnostics)),
  };
  const selection = withoutShard(first.selection);
  if (selection) merged.selection = selection;
  else delete merged.selection;
  const accessibility = mergeAccessibilityResults(ordered.map((p) => p.bundle.accessibility));
  if (accessibility) merged.accessibility = accessibility;
  else delete merged.accessibility;
  return merged;
}

/** What folding a capture of some scenarios into a baseline did. */
export interface AbsorbedCapture {
  bundle: CaptureBundle;
  /** Baseline scenarios the capture replaced. */
  replaced: string[];
  /** Scenarios the baseline did not have. */
  added: string[];
  /** Baseline scenarios outside the capture's selection, kept as they were. */
  kept: string[];
  /** Baseline scenarios inside the selection that the capture no longer has (dropped). */
  removed: string[];
}

/**
 * Folds a capture of some scenarios (one with a `selection`) into a baseline: the scenarios the
 * selection covers are taken from the capture, the others stay as approved. The two must come
 * from the same config, MotionPR, engine build and platform (`CAPTURE_PARTIAL` otherwise), or the
 * baseline would mix captures that are not comparable with one another.
 */
export function absorbPartialCapture(
  baseline: CaptureBundle,
  partial: CaptureBundle,
): AbsorbedCapture {
  const selection = partial.selection;
  if (!selection) throw new MotionprError("INTERNAL", "absorbPartialCapture needs a selection.");
  const diff = differences(baseline, partial);
  if (diff.length)
    throw new MotionprError(
      "CAPTURE_PARTIAL",
      `Capture ${partial.id} covers part of the scenarios (${describeSelection(selection)}) and cannot be combined with baseline ${baseline.id} (${diff.join("; ")}).`,
      {
        hint: "Capture every scenario (without --scenario, --viewport or --shard, or merge the shards with `motionpr merge`) and approve that capture instead.",
      },
    );
  const fresh = new Map(partial.scenarios.map((s) => [s.key, s]));
  const replaced: string[] = [];
  const kept: string[] = [];
  const removed: string[] = [];
  const scenarios = baseline.scenarios.flatMap((s) => {
    if (!selectionCovers(selection, s)) {
      kept.push(s.key);
      return [s];
    }
    const next = fresh.get(s.key);
    if (!next) {
      removed.push(s.key);
      return [];
    }
    replaced.push(s.key);
    fresh.delete(s.key);
    return [next];
  });
  const added = [...fresh.keys()];
  scenarios.push(...fresh.values());
  const assets = { ...baseline.assets, ...partial.assets };
  const merged: CaptureBundle = {
    ...partial,
    scenarios,
    assets,
    diagnostics: dedupe([...baseline.diagnostics, ...partial.diagnostics]),
  };
  delete merged.selection;
  if (baseline.selection) merged.selection = baseline.selection;
  // The capture's accessibility audit covers its scenarios only, not the combined baseline.
  delete merged.accessibility;
  const used = new Set(referencedAssets(merged));
  merged.assets = Object.fromEntries(Object.entries(assets).filter(([id]) => used.has(id)));
  return { bundle: merged, replaced, added, kept, removed };
}

/**
 * Writes a bundle whose assets come from other capture directories to `dest`: assets are copied
 * from the first source that has them, then the directory replaces `dest` (or is created).
 */
export async function writeCombinedCapture(
  dest: string,
  bundle: CaptureBundle,
  sources: readonly CapturePart[],
): Promise<void> {
  const staging = `${dest}.staging-${randomBytes(3).toString("hex")}`;
  try {
    await mkdir(dirname(dest), { recursive: true });
    await mkdir(join(staging, "assets"), { recursive: true });
    for (const [id, asset] of Object.entries(bundle.assets)) {
      const from = sources.find((s) => s.bundle.assets[id]);
      if (!from) throw new MotionprError("MERGE_FAILED", `Asset ${id} is in none of the captures.`);
      await cp(join(from.dir, from.bundle.assets[id]!.file), join(staging, asset.file));
    }
    await writeCaptureBundle(staging, bundle);
    const backup = `${dest}.previous-${randomBytes(3).toString("hex")}`;
    const hadDest = await pathExists(dest);
    if (hadDest) await rename(dest, backup);
    try {
      await rename(staging, dest);
    } catch (error) {
      if (hadDest) await rename(backup, dest);
      throw error;
    }
    if (hadDest) await rm(backup, { recursive: true, force: true });
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}
