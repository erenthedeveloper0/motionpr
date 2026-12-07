import { appendFile, rm } from "node:fs/promises";
import { join, relative } from "node:path";
import {
  BROWSER_LABELS,
  MotionprError,
  browserPaths,
  generateCaptureId,
  isMotionprError,
  parseShard,
  previewsNote,
  readCaptureBundle,
  resolveBaselineDir,
  webServers,
  type AccessibilityResult,
  type BrowserName,
  type BudgetResult,
  type CaptureBundle,
  type ComparisonResult,
  type ReportPreview,
} from "@motionpr/core";
import { runCapture, startWebServers } from "@motionpr/capture";
import {
  accessibilityExitCode,
  budgetExitCode,
  checkBudgets,
  exitCodeFor,
} from "@motionpr/comparison";
import { writeBrowserIndex, writeBrowserReportSummary } from "@motionpr/report";
import {
  captureProject,
  compareDirs,
  comparisonDir,
  reportDir,
  startProjectServers,
  writeReport,
} from "../api.ts";
import { assertUrlsFree, checkoutBase, type BaseCheckout } from "../against.ts";
import { loadConfig, type LoadedConfig } from "../config/load.ts";
import {
  accessibilityMarkdown,
  budgetsMarkdown,
  captureMarkdown,
  comparisonMarkdown,
  printAccessibility,
  printBudgets,
  printCaptureSummary,
  printComparison,
} from "../output/format.ts";
import { openInBrowser } from "../runtime/open.ts";
import { abortSignal, onCleanup } from "../runtime/signals.ts";
import type { Terminal } from "../output/terminal.ts";
import { viewportFilter } from "./capture.ts";
import { parseThreshold } from "./compare.ts";
import {
  assertBrowsersInstalled,
  banner,
  browserList,
  captureProgress,
  combineExitCodes,
  cwdOf,
  forEachEngine,
  makeTerminal,
  parseWorkers,
  printJson,
  selectBrowsers,
  type GlobalOptions,
} from "./shared.ts";

export interface RunCommandOptions extends GlobalOptions {
  scenario?: string[];
  viewport?: string[];
  project?: string[];
  /** `--browser`: engine names, comma lists or `all` (repeatable). */
  browser?: string[];
  headed?: boolean;
  debug?: boolean;
  threshold?: string;
  open?: boolean;
  webServer?: boolean;
  allowMissingBaseline?: boolean;
  summary?: boolean;
  /**
   * `--against <ref>`: compare with that commit, built, served and captured in this run from a
   * temporary git worktree, instead of with the committed baseline.
   */
  against?: string;
  /** `--shard <index>/<total>`: capture and compare one part of the scenario runs. */
  shard?: string;
  /** `--workers <n>`: scenario runs captured at the same time. */
  workers?: string;
  /** `--parallel`: with several engines, run all of them at the same time. */
  parallel?: boolean;
  /** `--accessibility` / `--no-accessibility`: audit reduced motion (default: the config's). */
  accessibility?: boolean;
}

async function writeStepSummary(markdown: string, enabled: boolean): Promise<void> {
  const file = process.env.GITHUB_STEP_SUMMARY;
  if (!enabled || !file || !markdown) return;
  await appendFile(file, markdown);
}

/** What one engine's part of a run produced. */
export interface BrowserRunOutcome {
  browser: BrowserName;
  /** `passed`/`failed` (compared), `no-baseline` (capture only), `error` (could not run). */
  status: "passed" | "failed" | "no-baseline" | "error";
  exitCode: number;
  capture: { id: string; dir: string; version: string } | null;
  report: string | null;
  /** `summary.md` next to the report: the summary and the animated previews. */
  summaryFile: string | null;
  /** Animated previews of the changed checkpoints (`file` is an absolute path). */
  previews: ReportPreview[];
  result: ComparisonResult | null;
  /** The current capture checked against the motion budgets; null when none is configured. */
  budgets: BudgetResult | null;
  /** The reduced-motion audit of the current capture; null when the run did not audit. */
  accessibility: AccessibilityResult | null;
  error: { code: string; message: string; hint?: string } | null;
  /** True when the baseline was read from the 0.1 single-browser layout. */
  legacyBaseline: boolean;
}

/** The base side of an `--against` run: the commit and what was captured from it. */
interface BaseSide {
  ref: string;
  commit: string;
  /** Base captures by engine; an engine whose base capture failed is missing. */
  captures: Map<BrowserName, { dir: string; bundle: CaptureBundle }>;
}

interface RunContext {
  t: Terminal;
  loaded: LoadedConfig;
  options: RunCommandOptions;
  multi: boolean;
  base: BaseSide | null;
  shard: { index: number; total: number } | undefined;
  workers: number | undefined;
}

/** One engine's outcome, and the Markdown it adds to `$GITHUB_STEP_SUMMARY`. */
interface EngineRun {
  outcome: BrowserRunOutcome;
  summary: string;
}

async function runOne(ctx: RunContext, browserName: BrowserName): Promise<EngineRun> {
  const { t, loaded, options, multi, base, shard, workers } = ctx;
  const { config, paths } = loaded;
  const label = BROWSER_LABELS[browserName];
  const own = browserPaths(paths, browserName);
  const viewports = viewportFilter(options);
  const threshold = parseThreshold(options.threshold);
  const baseCapture = base?.captures.get(browserName) ?? null;
  if (base && !baseCapture)
    throw new MotionprError(
      "CAPTURE_FAILED",
      `No ${label} capture of ${base.ref} to compare with.`,
    );
  const baselineAt = baseCapture
    ? { dir: baseCapture.dir, legacy: false }
    : await resolveBaselineDir(paths, browserName);

  // 1–5: capture (servers are already running).
  const { bundle, dir } = await captureProject(loaded, {
    browserName,
    ...(options.scenario?.length ? { scenarios: options.scenario } : {}),
    ...(viewports ? { viewports } : {}),
    ...(options.headed || options.debug ? { headless: false } : {}),
    ...(options.debug ? { debug: true } : {}),
    ...(shard ? { shard } : {}),
    ...(workers ? { workers } : {}),
    ...(options.accessibility !== undefined ? { accessibility: options.accessibility } : {}),
    onAccessibilityPass: () => {
      if (!options.json)
        t.step(
          `${multi ? `${label}: ` : ""}capturing again with prefers-reduced-motion: reduce (accessibility audit)`,
        );
    },
    webServer: false,
    signal: abortSignal,
    onEvent: captureProgress(t, {
      concurrent: (workers ?? loaded.config.capture.concurrency) > 1,
    }),
  });
  const capture = { id: bundle.id, dir, version: bundle.environment.browser.version };
  const heading = multi ? `### ${label}\n\n` : "";
  // Budgets hold the current capture to the config's rules, with or without a baseline; the
  // reduced-motion audit was made with it.
  const budgets = checkBudgets(bundle, config.budgets);
  const accessibility = bundle.accessibility ?? null;
  const checkSections =
    (budgets ? `\n${budgetsMarkdown(budgets)}` : "") +
    (accessibility ? `\n${accessibilityMarkdown(accessibility)}` : "");

  // 6: no baseline for this engine → capture-only report.
  if (!baselineAt) {
    const out = reportDir(paths, browserName);
    const note = `No approved ${label} baseline was found, so no comparison ran. Commit \`${relativeTo(loaded.rootDir, own.baseline)}\` to enable comparisons.`;
    const report = await writeReport({
      outputDir: out,
      candidate: { dir, bundle },
      notes: [
        `No approved ${label} baseline yet: this report inspects the current ${label} capture only.`,
      ],
      budgets,
      summary: captureMarkdown(bundle, note) + checkSections,
    });
    await writeBrowserReportSummary(out, summaryOf(browserName, bundle, null));
    if (!options.json) {
      printCaptureSummary(t, bundle, dir);
      if (budgets) printBudgets(t, budgets);
      if (accessibility) printAccessibility(t, accessibility);
      t.write();
      t.warn(`No approved ${label} baseline yet, so there is nothing to compare against.`);
      t.hint(
        `Baselines are per browser. Review the report, then approve this capture and commit ${relativeTo(loaded.rootDir, own.baseline)}.`,
      );
      t.write(`  ${t.c.bold("Report")}  ${t.tech(report.indexPath)}`);
    }
    const summary = heading + captureMarkdown(bundle, note) + checkSections;
    const failedScenarios = bundle.scenarios.some((s) => s.status === "failed");
    const ciFailure = t.ci && !options.allowMissingBaseline;
    const outcome: BrowserRunOutcome = {
      browser: browserName,
      status: "no-baseline",
      exitCode: combineExitCodes([
        ciFailure || failedScenarios ? 2 : 0,
        budgetExitCode(budgets),
        accessibilityExitCode(accessibility),
      ]),
      capture,
      report: report.indexPath,
      summaryFile: report.summaryPath,
      previews: [],
      result: null,
      budgets,
      accessibility,
      error: null,
      legacyBaseline: false,
    };
    return { outcome, summary };
  }

  // 7–8: compare with this engine's baseline (or the base commit's capture) and report.
  const baselineBundle = baseCapture?.bundle ?? (await readCaptureBundle(baselineAt.dir));
  const comparisonConfig = threshold
    ? { ...config.comparison, failOn: threshold }
    : config.comparison;
  const outDir = comparisonDir(paths, browserName);
  const { result } = await compareDirs({
    baselineDir: baselineAt.dir,
    candidateDir: dir,
    config: comparisonConfig,
    outputDir: outDir,
  });
  const out = reportDir(paths, browserName);
  const againstLine = base ? { against: { ref: base.ref, commit: base.commit } } : {};
  const report = await writeReport({
    outputDir: out,
    candidate: { dir, bundle },
    baseline: { dir: baselineAt.dir, bundle: baselineBundle },
    comparison: { dir: outDir, result },
    ...(base
      ? {
          notes: [
            `Baseline: ${base.ref} (${base.commit.slice(0, 7)}), built, served and captured in this run from a temporary git worktree.`,
          ],
        }
      : {}),
    budgets,
    previews: config.previews,
    summary: comparisonMarkdown(result, againstLine) + checkSections,
  });
  const previews = report.previews.map((p) => ({ ...p, file: join(out, p.file) }));
  await writeBrowserReportSummary(out, summaryOf(browserName, bundle, result));
  if (!options.json) {
    t.write();
    printComparison(t, result, {
      reportPath: report.indexPath,
      ...(report.summaryPath
        ? { previews: { count: report.previews.length, summaryPath: report.summaryPath } }
        : {}),
    });
    if (budgets) printBudgets(t, budgets);
    if (accessibility) printAccessibility(t, accessibility);
    if (baselineAt.legacy)
      t.hint(
        `The ${label} baseline is in the 0.1 layout (${relativeTo(loaded.rootDir, baselineAt.dir)}). \`npx motionpr baseline migrate\` moves it to ${relativeTo(loaded.rootDir, own.baseline)}.`,
      );
  }
  // The step summary cannot show images: it says where the previews are.
  const note = report.summaryPath
    ? previewsNote(previews.length, {
        path: relative(paths.report, report.summaryPath).split("\\").join("/"),
        artifactName: "motionpr-report",
      })
    : "";
  const summary =
    heading +
    comparisonMarkdown(result, { artifactName: "motionpr-report", ...againstLine }) +
    (note ? `\n${note}` : "") +
    checkSections;
  const outcome: BrowserRunOutcome = {
    browser: browserName,
    status: result.summary.status,
    exitCode: combineExitCodes([
      exitCodeFor(result),
      budgetExitCode(budgets),
      accessibilityExitCode(accessibility),
    ]),
    capture,
    report: report.indexPath,
    summaryFile: report.summaryPath,
    previews,
    result,
    budgets,
    accessibility,
    error: null,
    legacyBaseline: baselineAt.legacy,
  };
  return { outcome, summary };
}

function errorOutcome(
  browser: BrowserName,
  error: Error & { code: string; hint?: string | undefined },
): BrowserRunOutcome {
  return {
    browser,
    status: "error",
    exitCode: 2,
    capture: null,
    report: null,
    summaryFile: null,
    previews: [],
    result: null,
    budgets: null,
    accessibility: null,
    error: {
      code: error.code,
      message: error.message,
      ...(error.hint ? { hint: error.hint } : {}),
    },
    legacyBaseline: false,
  };
}

function summaryOf(browser: BrowserName, bundle: CaptureBundle, result: ComparisonResult | null) {
  return {
    key: browser,
    browser: `${BROWSER_LABELS[browser]} ${bundle.environment.browser.version}`,
    status: result ? result.summary.status : ("capture-only" as const),
    counts: result ? result.summary.counts : null,
    scenarios: bundle.scenarios.length,
    captureId: bundle.id,
    generatedAt: new Date().toISOString(),
  };
}

function relativeTo(root: string, path: string): string {
  return path.startsWith(`${root}/`) || path.startsWith(`${root}\\`)
    ? path.slice(root.length + 1)
    : path;
}

/**
 * Captures the base commit of an `--against` run with every engine, its servers started in the
 * worktree. An engine that fails here is reported by the caller and not captured again.
 */
async function captureBase(
  ctx: Omit<RunContext, "base">,
  checkout: BaseCheckout,
  browsers: readonly BrowserName[],
): Promise<{ side: BaseSide; errors: Map<BrowserName, Error & { code: string; hint?: string }> }> {
  const { t, loaded, options, multi, shard, workers } = ctx;
  const viewports = viewportFilter(options);
  const captures: BaseSide["captures"] = new Map();
  const errors = new Map<BrowserName, Error & { code: string; hint?: string }>();
  t.write();
  t.write(`  ${t.c.bold(`Base: ${checkout.ref}`)} ${t.c.dim(checkout.commit.slice(0, 7))}`);
  const servers = await startWebServers(serversWithoutReuse(loaded), {
    cwd: checkout.rootDir,
    logger: { info: (m) => t.step(m), output: (l) => t.debug(l) },
    signal: abortSignal,
  });
  const unregister = onCleanup(servers.stop);
  try {
    await forEachEngine(t, browsers, parallelOf(options, browsers), async (browserName, t) => {
      if (multi) t.write(`  ${t.c.dim(BROWSER_LABELS[browserName])}`);
      const dir = join(loaded.paths.data, "tmp", "base", browserName);
      await rm(dir, { recursive: true, force: true });
      try {
        const { bundle } = await runCapture({
          config: loaded.config,
          rootDir: loaded.rootDir,
          outputDir: dir,
          id: generateCaptureId(),
          browserName,
          ...(options.scenario?.length ? { scenarios: options.scenario } : {}),
          ...(viewports ? { viewports } : {}),
          ...(options.headed || options.debug ? { headless: false } : {}),
          ...(options.debug ? { debug: true } : {}),
          ...(shard ? { shard } : {}),
          ...(workers ? { workers } : {}),
          signal: abortSignal,
          onEvent: captureProgress(t, {
            concurrent: (workers ?? loaded.config.capture.concurrency) > 1,
          }),
          git: { commit: checkout.commit, branch: checkout.ref },
        });
        captures.set(browserName, { dir, bundle });
        const failed = bundle.scenarios.filter((s) => s.status === "failed");
        if (failed.length && !options.json)
          t.warn(
            `${failed.length} scenario${failed.length === 1 ? "" : "s"} failed at ${checkout.ref}: ${failed.map((s) => s.key).join(", ")}. Their checkpoints count as new.`,
          );
      } catch (error) {
        if (!multi || !isMotionprError(error) || error.code === "ABORTED") throw error;
        t.fail(`${BROWSER_LABELS[browserName]} at ${checkout.ref}: ${error.message}`);
        if (error.hint) t.hint(error.hint);
        errors.set(browserName, error);
      }
    });
  } finally {
    await servers.stop();
    unregister();
  }
  return { side: { ref: checkout.ref, commit: checkout.commit, captures }, errors };
}

/**
 * The configured web servers for an `--against` run. The base and the current version are served
 * on the same URL one after the other, so neither may reuse a server that is already running.
 */
/** Whether the engines of this run are captured at the same time (`--parallel`, several engines). */
function parallelOf(options: RunCommandOptions, browsers: readonly BrowserName[]): boolean {
  return Boolean(options.parallel) && browsers.length > 1;
}

function serversWithoutReuse(loaded: LoadedConfig) {
  return webServers(loaded.config).map((server) => ({ ...server, reuseExistingServer: false }));
}

/** Usage errors of `--against`, raised before anything is checked out or started. */
function assertAgainstUsable(options: RunCommandOptions, loaded: LoadedConfig | null): void {
  if (options.against === undefined) return;
  if (options.webServer === false)
    throw new MotionprError(
      "CONFIG_INVALID",
      "--against cannot be combined with --no-web-server.",
      {
        hint: "--against builds and serves the base commit with the configured web servers, then the current version. To compare servers you start yourself, capture each with `motionpr capture -o <dir>` and compare the two directories.",
      },
    );
  if (loaded && webServers(loaded.config).length === 0)
    throw new MotionprError("CONFIG_INVALID", "--against needs a configured webServer.", {
      hint: "MotionPR starts the webServer command in a worktree of the base commit to build and serve it, then in the current checkout. Add webServer to the config (docs/configuration/web-server.md).",
    });
}

export async function runCommand(options: RunCommandOptions): Promise<number> {
  const t = makeTerminal(options);
  banner(t, "run");
  selectBrowsers(options.browser, "chromium"); // usage errors before anything else
  parseThreshold(options.threshold);
  const shard = options.shard === undefined ? undefined : parseShard(options.shard);
  const workers = parseWorkers(options.workers);
  assertAgainstUsable(options, null);
  const loaded = await loadConfig({
    cwd: cwdOf(options),
    ...(options.config ? { config: options.config } : {}),
    ...(options.env ? { env: options.env } : {}),
  });
  const { config, paths } = loaded;
  const browsers = selectBrowsers(options.browser, config.browser.name);
  const headless = options.headed || options.debug ? false : config.browser.headless;
  assertBrowsersInstalled(browsers, config, headless);
  assertAgainstUsable(options, loaded);
  const multi = browsers.length > 1;
  const parallel = parallelOf(options, browsers);
  t.debug(`Config ${loaded.file}`);
  t.step(
    `${config.scenarios.length} scenario${config.scenarios.length === 1 ? "" : "s"} from ${t.c.dim(loaded.file.slice(loaded.rootDir.length + 1))}${multi ? ` in ${browserList(browsers)}` : browsers[0] !== "chromium" ? ` in ${BROWSER_LABELS[browsers[0]!]}` : ""}${options.against !== undefined ? `, against ${options.against}` : ""}${parallel ? ", engines at the same time" : ""}`,
  );
  if (shard) t.step(`Shard ${shard.index} of ${shard.total}`);

  // --against: check out, install, serve and capture the base commit first. Its worktree is
  // removed as soon as its captures exist (and on Ctrl+C).
  let base: BaseSide | null = null;
  const baseErrors = new Map<BrowserName, Error & { code: string; hint?: string }>();
  if (options.against !== undefined) {
    await assertUrlsFree(serversWithoutReuse(loaded));
    const checkout = await checkoutBase(loaded, {
      ref: options.against,
      signal: abortSignal,
      logger: { info: (m) => t.step(m), output: (l) => t.debug(l) },
      onWorktree: (remove) => onCleanup(remove),
    });
    try {
      const captured = await captureBase(
        { t, loaded, options, multi, shard, workers },
        checkout,
        browsers,
      );
      base = captured.side;
      for (const [browser, error] of captured.errors) baseErrors.set(browser, error);
    } finally {
      await checkout.remove();
    }
    t.write();
    t.write(`  ${t.c.bold("Current")}`);
  }

  const servers = base
    ? await startWebServers(serversWithoutReuse(loaded), {
        cwd: loaded.rootDir,
        logger: { info: (m) => t.step(m), output: (l) => t.debug(l) },
        signal: abortSignal,
      }).then((handle) => {
        onCleanup(handle.stop);
        return handle;
      })
    : await startProjectServers(loaded, {
        enabled: options.webServer !== false,
        signal: abortSignal,
        serverLogger: { info: (m) => t.step(m), output: (l) => t.debug(l) },
        onServers: (stop) => onCleanup(stop),
      });
  let runs: EngineRun[];
  try {
    runs = await forEachEngine(t, browsers, parallel, async (browserName, t) => {
      if (multi) {
        t.write();
        t.write(`  ${t.c.bold(BROWSER_LABELS[browserName])}`);
      }
      // Already reported when the base was captured; the current side is not captured for it.
      const baseError = baseErrors.get(browserName);
      if (baseError) {
        t.fail(`${BROWSER_LABELS[browserName]}: not compared (no capture of ${base?.ref})`);
        return { outcome: errorOutcome(browserName, baseError), summary: "" };
      }
      try {
        return await runOne({ t, loaded, options, multi, base, shard, workers }, browserName);
      } catch (error) {
        // One engine failing to launch must not hide the others' results, but it always fails
        // the run: a requested browser that did not run is never silently skipped.
        if (!multi || !isMotionprError(error) || error.code === "ABORTED") throw error;
        t.fail(`${BROWSER_LABELS[browserName]}: ${error.message}`);
        if (error.hint) t.hint(error.hint);
        return { outcome: errorOutcome(browserName, error), summary: "" };
      }
    });
  } finally {
    await servers?.stop();
  }

  // In engine order, whether the engines ran one after another or at the same time.
  await writeStepSummary(runs.map((r) => r.summary).join(""), options.summary !== false);
  const outcomes = runs.map((r) => r.outcome);
  const index = await writeBrowserIndex({
    reportRoot: paths.report,
    project: config.project.name ?? loaded.rootDir.split(/[\\/]/).pop() ?? "MotionPR",
  });
  const exitCode = combineExitCodes(outcomes.map((o) => o.exitCode));
  const against = base ? { against: { ref: base.ref, commit: base.commit } } : {};

  if (options.json) {
    if (!multi) {
      const o = outcomes[0]!;
      printJson(
        o.result
          ? {
              ...o.result,
              browser: o.browser,
              capture: { id: o.capture!.id, dir: o.capture!.dir },
              report: o.report,
              summaryFile: o.summaryFile,
              previews: o.previews,
              ...against,
              ...(o.budgets ? { budgets: o.budgets } : {}),
              ...(o.accessibility ? { accessibility: o.accessibility } : {}),
            }
          : {
              status: "no-baseline",
              browser: o.browser,
              capture: { id: o.capture!.id, dir: o.capture!.dir },
              report: o.report,
              summaryFile: o.summaryFile,
              ...(o.budgets ? { budgets: o.budgets } : {}),
              ...(o.accessibility ? { accessibility: o.accessibility } : {}),
            },
      );
    } else {
      printJson({
        kind: "motionpr-run",
        exitCode,
        reportIndex: index.indexPath,
        ...against,
        browsers: outcomes.map((o) => ({
          browser: o.browser,
          status: o.status,
          exitCode: o.exitCode,
          capture: o.capture,
          report: o.report,
          summaryFile: o.summaryFile,
          previews: o.previews,
          summary: o.result?.summary ?? null,
          differences: o.result?.differences ?? [],
          ...(o.budgets ? { budgets: o.budgets } : {}),
          ...(o.accessibility ? { accessibility: o.accessibility } : {}),
          error: o.error,
        })),
      });
    }
  } else {
    if (multi) {
      t.write();
      t.write(`  ${t.c.bold("Browsers")}`);
      for (const o of outcomes) {
        const state =
          o.status === "passed"
            ? t.c.green("passed")
            : o.status === "failed"
              ? t.c.red("regression")
              : o.status === "no-baseline"
                ? t.c.yellow("no baseline")
                : t.c.red("did not run");
        const budget =
          (o.budgets?.status === "failed" ? t.c.red(" · over budget") : "") +
          (o.accessibility?.status === "failed" ? t.c.red(" · reduced-motion audit failed") : "");
        t.write(
          `    ${BROWSER_LABELS[o.browser].padEnd(9)} ${state}${budget}${o.capture ? t.c.dim(`  ${o.capture.version} · ${o.capture.id}`) : ""}`,
        );
      }
      t.write(`  ${t.c.bold("Reports")} ${t.tech(index.indexPath)}`);
    }
    const flag = multi
      ? ` --browser ${browsers.length === 3 ? "all" : browsers.join(",")}`
      : browsers[0] !== config.browser.name
        ? ` --browser ${browsers[0]}`
        : "";
    if (outcomes.some((o) => o.status === "no-baseline"))
      t.next([
        "npx motionpr report --open",
        `npx motionpr baseline accept${
          outcomes.length > 1
            ? ` --browser ${outcomes
                .filter((o) => o.status === "no-baseline")
                .map((o) => o.browser)
                .join(",")}`
            : flag
        }`,
      ]);
    else if (outcomes.some((o) => o.status === "failed"))
      t.next(
        base
          ? ["npx motionpr report --open"]
          : [
              "npx motionpr report --open",
              `npx motionpr baseline accept${flag}   # if the changes are intended`,
            ],
      );
    if (t.ci && !options.allowMissingBaseline && outcomes.some((o) => o.status === "no-baseline"))
      t.fail(
        "Failing because CI has no baseline to compare against (use --allow-missing-baseline to permit this).",
      );
  }
  if (options.open) {
    const target = multi ? index.indexPath : outcomes[0]?.report;
    if (target) await openInBrowser(target);
  }
  return exitCode;
}
