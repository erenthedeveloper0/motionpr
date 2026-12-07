/**
 * Programmatic API. Everything the CLI does is available here so MotionPR can be scripted
 * (custom CI steps, test-runner integration) without spawning the CLI.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import {
  accessibilityEnabled,
  accessibilityMarkdown,
  browserPaths,
  budgetsMarkdown,
  captureBrowser,
  captureMarkdown,
  comparisonMarkdown,
  generateCaptureId,
  isBrowserName,
  pruneCaptures,
  readCaptureBundle,
  setLatestCapture,
  webServers,
  writeCaptureBundle,
  type AccessibilityResult,
  type BrowserName,
  type BudgetResult,
  type CaptureBundle,
  type ComparisonConfig,
  type ComparisonResult,
  type MotionprPaths,
  type ResolvedConfig,
  type ResolvedPreviews,
} from "@motionpr/core";
import {
  runCapture,
  startWebServers,
  type CaptureEvent,
  type WebServerLogger,
} from "@motionpr/capture";
import { auditReducedMotion, compareCaptures } from "@motionpr/comparison";
import { generateReport, type GeneratedReport } from "@motionpr/report";
import { readViewerTemplate } from "./assets.ts";
import type { LoadedConfig } from "./config/load.ts";
import { reducedMotionConfig } from "./reduced-motion.ts";

export interface CaptureProjectOptions {
  /**
   * Engine to capture with (default: the config's `browser.name`). The capture is written to
   * `.motionpr/captures/<browser>/<id>` and becomes that engine's `latest`.
   */
  browserName?: BrowserName;
  scenarios?: string[];
  viewports?: string[];
  headless?: boolean;
  debug?: boolean;
  /** Write the capture here instead of `<captures>/<id>`. */
  outputDir?: string;
  /** Start configured web servers (default true). */
  webServer?: boolean;
  signal?: AbortSignal;
  onEvent?: (event: CaptureEvent) => void;
  serverLogger?: WebServerLogger;
  /** Called with a stop function so callers can register cleanup (e.g. on Ctrl+C). */
  onServers?: (stop: () => Promise<void>) => void;
  /** Capture one shard of the scenario runs (`--shard 2/4`); see `CaptureOptions.shard`. */
  shard?: { index: number; total: number };
  /** Scenario runs captured at the same time (default: `capture.concurrency`). */
  workers?: number;
  /**
   * Audit reduced motion (default: the config's `accessibility.enabled`): capture every scenario
   * again with `prefers-reduced-motion: reduce` and store what still moves in the capture's
   * `accessibility`. A config that captures with `browser.reducedMotion: "reduce"` is audited
   * from its own capture, without a second one.
   */
  accessibility?: boolean;
  /** Called before the reduced-motion capture starts (its progress comes through `onEvent`). */
  onAccessibilityPass?: () => void;
}

export interface ProjectCapture {
  bundle: CaptureBundle;
  dir: string;
}

/**
 * Starts the configured web servers (or reuses running ones, per config) once, for one or more
 * captures. Returns null when none are configured or `enabled` is false.
 */
export async function startProjectServers(
  loaded: LoadedConfig,
  options: Pick<CaptureProjectOptions, "serverLogger" | "signal" | "onServers"> & {
    enabled?: boolean;
  } = {},
): Promise<{ stop(): Promise<void> } | null> {
  const servers =
    options.enabled === false || webServers(loaded.config).length === 0
      ? null
      : await startWebServers(webServers(loaded.config), {
          cwd: loaded.rootDir,
          ...(options.serverLogger ? { logger: options.serverLogger } : {}),
          ...(options.signal ? { signal: options.signal } : {}),
        });
  if (servers) options.onServers?.(servers.stop);
  return servers;
}

/** Starts web servers if configured, captures every scenario, and records the capture as latest. */
export async function captureProject(
  loaded: LoadedConfig,
  options: CaptureProjectOptions = {},
): Promise<ProjectCapture> {
  const { config, rootDir, paths } = loaded;
  const browserName = options.browserName ?? config.browser.name;
  const captures = browserPaths(paths, browserName).captures;
  const id = generateCaptureId();
  const dir = options.outputDir ?? join(captures, id);
  const servers = await startProjectServers(loaded, {
    enabled: options.webServer !== false,
    ...(options.serverLogger ? { serverLogger: options.serverLogger } : {}),
    ...(options.signal ? { signal: options.signal } : {}),
    ...(options.onServers ? { onServers: options.onServers } : {}),
  });
  try {
    const outcome = await runCapture({
      config,
      rootDir,
      outputDir: dir,
      id,
      browserName,
      ...(options.scenarios ? { scenarios: options.scenarios } : {}),
      ...(options.viewports ? { viewports: options.viewports } : {}),
      ...(options.headless !== undefined ? { headless: options.headless } : {}),
      ...(options.debug ? { debug: true } : {}),
      ...(options.signal ? { signal: options.signal } : {}),
      ...(options.onEvent ? { onEvent: options.onEvent } : {}),
      ...(options.shard ? { shard: options.shard } : {}),
      ...(options.workers ? { workers: options.workers } : {}),
    });
    if (accessibilityEnabled(config.accessibility, options.accessibility)) {
      outcome.bundle.accessibility = await auditProject(loaded, outcome.bundle, {
        ...options,
        browserName,
        id,
      });
      await writeCaptureBundle(dir, outcome.bundle);
    }
    const insideCaptures =
      !relative(captures, dir).startsWith("..") && relative(captures, dir).split(sep).length === 1;
    if (insideCaptures) {
      await setLatestCapture(captures, id);
      await pruneCaptures(captures, config.output.keep);
    }
    return outcome;
  } finally {
    await servers?.stop();
  }
}

/**
 * The motion accessibility audit of a capture: the same scenarios captured again with
 * `prefers-reduced-motion: reduce` (`reducedMotionConfig`: no filmstrips, no checkpoint
 * screenshots, a checkpoint at page load; into a temporary directory that is removed afterwards)
 * and checked with `auditReducedMotion`. A capture already made with reduced motion is audited as
 * it is.
 */
async function auditProject(
  loaded: LoadedConfig,
  captured: CaptureBundle,
  options: CaptureProjectOptions & { browserName: BrowserName; id: string },
): Promise<AccessibilityResult> {
  const { config, rootDir } = loaded;
  if (config.browser.reducedMotion === "reduce")
    return auditReducedMotion({ reduced: captured, full: null, config: config.accessibility });
  options.onAccessibilityPass?.();
  const dir = await mkdtemp(join(tmpdir(), "motionpr-reduced-motion-"));
  const forward = options.onEvent;
  try {
    const { bundle } = await runCapture({
      config: reducedMotionConfig(config),
      rootDir,
      outputDir: dir,
      id: `${options.id}-reduced-motion`,
      browserName: options.browserName,
      ...(captured.project.git ? { git: captured.project.git } : {}),
      ...(options.scenarios ? { scenarios: options.scenarios } : {}),
      ...(options.viewports ? { viewports: options.viewports } : {}),
      ...(options.headless !== undefined ? { headless: options.headless } : {}),
      ...(options.debug ? { debug: true } : {}),
      ...(options.signal ? { signal: options.signal } : {}),
      ...(options.shard ? { shard: options.shard } : {}),
      ...(options.workers ? { workers: options.workers } : {}),
      ...(forward
        ? {
            // Same progress, marked as the reduced-motion pass; its diagnostics repeat the first
            // capture's, and a scenario that fails here is listed in the audit instead.
            onEvent: (event: CaptureEvent) => {
              if (event.type === "diagnostic") return;
              forward("key" in event ? { ...event, key: `${event.key} · reduced motion` } : event);
            },
          }
        : {}),
    });
    return auditReducedMotion({ reduced: bundle, full: captured, config: config.accessibility });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export interface CompareDirsOptions {
  baselineDir: string;
  candidateDir: string;
  config: ComparisonConfig;
  /** Where comparison.json and diff images go. */
  outputDir: string;
  /** Allow captures of different engines (see `compareCaptures`). Default false. */
  allowCrossBrowser?: boolean;
}

export interface DirComparison {
  result: ComparisonResult;
  baseline: CaptureBundle;
  candidate: CaptureBundle;
}

export async function compareDirs(options: CompareDirsOptions): Promise<DirComparison> {
  const [baseline, candidate] = await Promise.all([
    readCaptureBundle(options.baselineDir),
    readCaptureBundle(options.candidateDir),
  ]);
  const result = await compareCaptures({
    baseline: { dir: options.baselineDir, bundle: baseline },
    candidate: { dir: options.candidateDir, bundle: candidate },
    config: options.config,
    outputDir: options.outputDir,
    ...(options.allowCrossBrowser ? { allowCrossBrowser: true } : {}),
  });
  return { result, baseline, candidate };
}

export interface WriteReportOptions {
  outputDir: string;
  candidate: { dir: string; bundle: CaptureBundle };
  baseline?: { dir: string; bundle: CaptureBundle } | null;
  comparison?: { dir: string; result: ComparisonResult } | null;
  project?: string;
  notes?: string[];
  /** Budget findings to show in the report (`checkBudgets`); none when null or left out. */
  budgets?: BudgetResult | null;
  /**
   * Animated previews of the changed checkpoints (`loaded.config.previews`), written to
   * `previews/` and shown in `summary.md`. None when left out, `false` or disabled.
   */
  previews?: ResolvedPreviews | false;
  /**
   * Markdown for `summary.md`, before the previews. Default: the comparison's summary (or the
   * capture's), the budget findings and the reduced-motion audit, as `motionpr run` writes them
   * to `$GITHUB_STEP_SUMMARY`.
   */
  summary?: string;
}

/** The Markdown `writeReport` puts in `summary.md` when none is given. */
function defaultSummary(options: WriteReportOptions): string {
  const head = options.comparison
    ? comparisonMarkdown(options.comparison.result)
    : captureMarkdown(
        options.candidate.bundle,
        options.notes?.[0] ?? "No comparison: this report inspects the capture only.",
      );
  const audit = options.candidate.bundle.accessibility;
  return [
    head,
    ...(options.budgets ? [budgetsMarkdown(options.budgets)] : []),
    ...(audit ? [accessibilityMarkdown(audit)] : []),
  ].join("\n");
}

export async function writeReport(options: WriteReportOptions): Promise<GeneratedReport> {
  const previews = options.previews && options.previews.enabled ? options.previews : null;
  return generateReport({
    outputDir: options.outputDir,
    template: await readViewerTemplate(),
    candidate: { dir: options.candidate.dir, value: options.candidate.bundle },
    baseline: options.baseline
      ? { dir: options.baseline.dir, value: options.baseline.bundle }
      : null,
    comparison: options.comparison
      ? { dir: options.comparison.dir, value: options.comparison.result }
      : null,
    ...(options.project ? { project: options.project } : {}),
    ...(options.notes ? { notes: options.notes } : {}),
    ...(options.budgets ? { budgets: options.budgets } : {}),
    previews: previews ? { max: previews.max, size: previews.size, crop: previews.crop } : null,
    summary: options.summary ?? defaultSummary(options),
  });
}

/**
 * Name of the directory a comparison's output goes to: the engine (`firefox`), or
 * `<baseline>-vs-<candidate>` for a cross-browser comparison.
 */
export function comparisonKey(baseline: CaptureBundle, candidate: CaptureBundle): string {
  const b = captureBrowser(baseline);
  const c = captureBrowser(candidate);
  const safe = (n: string) => (isBrowserName(n) ? n : "other");
  return b === c ? safe(c) : `${safe(b)}-vs-${safe(c)}`;
}

/** Directory for one engine's comparison output (diff images + comparison.json). */
export function comparisonDir(paths: MotionprPaths, key: string = "chromium"): string {
  return join(paths.data, "comparison", key);
}

/** Directory for one engine's HTML report. */
export function reportDir(paths: MotionprPaths, key: string = "chromium"): string {
  return join(paths.report, key);
}

export function failOnOverride(
  config: ResolvedConfig,
  threshold: string | undefined,
): ComparisonConfig {
  if (!threshold) return config.comparison;
  return { ...config.comparison, failOn: threshold as ComparisonConfig["failOn"] };
}
