import { join, resolve } from "node:path";
import {
  BROWSER_LABELS,
  MotionprError,
  browserPaths,
  captureBrowser,
  generateCaptureId,
  isBrowserName,
  mergeShardBundles,
  orderShards,
  pathExists,
  pruneCaptures,
  readCaptureBundle,
  resolveCaptureRef,
  setLatestCapture,
  writeCombinedCapture,
  type CapturePart,
} from "@motionpr/core";
import { loadConfig } from "../config/load.ts";
import { printCaptureSummary } from "../output/format.ts";
import { banner, cwdOf, makeTerminal, printJson, type GlobalOptions } from "./shared.ts";

export interface MergeCommandOptions extends GlobalOptions {
  output?: string;
}

/**
 * `motionpr merge <captures...>`: puts the captures of a `--shard` run back together into the
 * capture a serial run would have made, written as the engine's latest capture (or to `-o`).
 */
export async function mergeCommand(
  options: MergeCommandOptions,
  refs: string[] = [],
): Promise<number> {
  const t = makeTerminal(options);
  banner(t, "merge");
  const cwd = cwdOf(options);
  if (refs.length === 0)
    throw new MotionprError("CONFIG_INVALID", "Name the shard captures to merge.", {
      hint: "npx motionpr merge shards/1 shards/2 shards/3",
    });
  const loaded = await loadConfig({
    cwd,
    ...(options.config ? { config: options.config } : {}),
    ...(options.env ? { env: options.env } : {}),
  });
  const parts: CapturePart[] = [];
  for (const ref of refs) {
    const dir = await resolveCaptureRef(ref, loaded.paths, cwd);
    parts.push({ dir, bundle: await readCaptureBundle(dir) });
  }
  const ordered = orderShards(parts);
  for (const part of ordered) {
    const shard = part.bundle.selection!.shard!;
    t.step(
      `Shard ${shard.index}/${shard.total}  ${part.bundle.id}  ${t.c.dim(`${part.bundle.scenarios.length} scenario run${part.bundle.scenarios.length === 1 ? "" : "s"} · ${part.dir}`)}`,
    );
  }
  const engine = captureBrowser(ordered[0]!.bundle);
  if (!isBrowserName(engine))
    throw new MotionprError("MERGE_FAILED", `The shards have an unknown browser "${engine}".`);
  const id = generateCaptureId();
  const captures = browserPaths(loaded.paths, engine).captures;
  const dir = options.output ? resolve(cwd, options.output) : join(captures, id);
  if (options.output && (await pathExists(dir)))
    throw new MotionprError("FILE_EXISTS", `${dir} already exists.`, {
      hint: "Choose a new directory for the merged capture, or remove that one.",
    });
  const bundle = mergeShardBundles(ordered, id);
  await writeCombinedCapture(dir, bundle, ordered);
  if (!options.output) {
    await setLatestCapture(captures, id);
    await pruneCaptures(captures, loaded.config.output.keep);
  }
  if (options.json) {
    printJson({
      id,
      dir,
      browser: { name: engine, version: bundle.environment.browser.version },
      shards: ordered.map((p) => ({ id: p.bundle.id, dir: p.dir })),
      scenarios: bundle.scenarios.map((s) => ({
        key: s.key,
        status: s.status,
        checkpoints: s.checkpoints.length,
        error: s.error?.message,
      })),
    });
    return 0;
  }
  printCaptureSummary(t, bundle, dir);
  t.success(
    `Merged ${ordered.length} shard${ordered.length === 1 ? "" : "s"} into ${BROWSER_LABELS[engine]} capture ${id}${options.output ? "" : " (now the latest)"}`,
  );
  const flag = engine === loaded.config.browser.name ? "" : ` --browser ${engine}`;
  t.next(
    options.output
      ? [`npx motionpr compare --current ${options.output}${flag}`]
      : [
          `npx motionpr compare${flag}`,
          `npx motionpr baseline accept${flag}   # approve this capture`,
        ],
  );
  return 0;
}
