/**
 * Which of the configured scenarios a capture covers. A capture of every scenario has no
 * selection; one made with `--scenario`, `--viewport` or `--shard` records them, so that comparing
 * it with a complete baseline leaves the scenarios it never ran out instead of calling them
 * removed.
 */
import { z } from "zod";
import { MotionprError } from "./errors.ts";

export const captureShardSchema = z.object({
  /** 1-based shard number. */
  index: z.number().int().min(1),
  /** Number of shards the run was split into. */
  total: z.number().int().min(1),
  /** Scenario keys (`<id>@<viewport>`) this shard ran, in run order. */
  keys: z.array(z.string()),
});
export type CaptureShard = z.infer<typeof captureShardSchema>;

export const captureSelectionSchema = z.object({
  /** `--scenario` filters as given: scenario ids, comma lists or `*` / `?` globs. */
  scenarios: z.array(z.string()).optional(),
  /** `--viewport` names. */
  viewports: z.array(z.string()).optional(),
  /** `--shard <index>/<total>`: the part of the (filtered) scenario runs this capture made. */
  shard: captureShardSchema.optional(),
});
export type CaptureSelection = z.infer<typeof captureSelectionSchema>;

/** Parses `--shard 2/4`. Throws CONFIG_INVALID for anything else. */
export function parseShard(value: string): { index: number; total: number } {
  const m = /^\s*(\d+)\s*\/\s*(\d+)\s*$/.exec(value);
  const index = m ? Number(m[1]) : NaN;
  const total = m ? Number(m[2]) : NaN;
  if (!m || index < 1 || total < 1 || index > total || total > 1000)
    throw new MotionprError("CONFIG_INVALID", `Invalid --shard "${value}".`, {
      hint: "Use <index>/<total> with 1 <= index <= total, e.g. --shard 2/4.",
    });
  return { index, total };
}

/**
 * The runs shard `index` of `total` takes from `count` runs: a contiguous block, as even as
 * possible with the first shards taking one more, so shards concatenated in order are the serial
 * run. Returns `[start, end)`.
 */
export function shardRange(count: number, index: number, total: number): [number, number] {
  const size = Math.floor(count / total);
  const extra = count % total;
  const start = (index - 1) * size + Math.min(index - 1, extra);
  return [start, start + size + (index <= extra ? 1 : 0)];
}

function globToRegExp(glob: string): RegExp {
  return new RegExp(
    `^${glob
      .replace(/[.+^${}()|[\]\\]/g, "\\$&")
      .replace(/\*/g, ".*")
      .replace(/\?/g, ".")}$`,
  );
}

/** Scenario filters as patterns: comma lists split, blanks dropped, `*` and `?` as globs. */
export function scenarioPatterns(filters: readonly string[]): RegExp[] {
  return filters
    .flatMap((f) => f.split(","))
    .map((f) => f.trim())
    .filter(Boolean)
    .map(globToRegExp);
}

/**
 * The selection a capture with these filters covers, or undefined when it covers every scenario
 * (no filter given).
 */
export function selectionOf(options: {
  scenarios?: readonly string[] | undefined;
  viewports?: readonly string[] | undefined;
  shard?: CaptureShard | undefined;
}): CaptureSelection | undefined {
  const scenarios = options.scenarios?.length ? [...options.scenarios] : undefined;
  const viewports = options.viewports?.length ? [...options.viewports] : undefined;
  const shard = options.shard ? { ...options.shard, keys: [...options.shard.keys] } : undefined;
  if (!scenarios && !viewports && !shard) return undefined;
  return {
    ...(scenarios ? { scenarios } : {}),
    ...(viewports ? { viewports } : {}),
    ...(shard ? { shard } : {}),
  };
}

/** The selection without its shard: what the shards of one run have in common. */
export function withoutShard(
  selection: CaptureSelection | undefined,
): CaptureSelection | undefined {
  if (!selection) return undefined;
  return selectionOf({ scenarios: selection.scenarios, viewports: selection.viewports });
}

/** Whether a scenario run (`<id>@<viewport>`) is inside a selection. */
export function selectionCovers(
  selection: CaptureSelection | undefined,
  scenario: { id: string; viewport: { name: string } },
): boolean {
  if (!selection) return true;
  if (selection.shard && !selection.shard.keys.includes(`${scenario.id}@${scenario.viewport.name}`))
    return false;
  if (selection.scenarios) {
    const patterns = scenarioPatterns(selection.scenarios);
    if (patterns.length && !patterns.some((p) => p.test(scenario.id))) return false;
  }
  if (selection.viewports && !selection.viewports.includes(scenario.viewport.name)) return false;
  return true;
}

/** Human description of a selection, e.g. `--scenario menu,cart --viewport mobile --shard 2/4`. */
export function describeSelection(selection: CaptureSelection): string {
  return [
    selection.scenarios?.length ? `--scenario ${selection.scenarios.join(",")}` : "",
    selection.viewports?.length ? `--viewport ${selection.viewports.join(",")}` : "",
    selection.shard ? `--shard ${selection.shard.index}/${selection.shard.total}` : "",
  ]
    .filter(Boolean)
    .join(" ");
}
