import { join, resolve } from "node:path";
import {
  BROWSER_LABELS,
  describeSelection,
  parseShard,
  type AccessibilityResult,
  type BrowserName,
  type BudgetResult,
} from "@motionpr/core";
import { accessibilityExitCode, budgetExitCode, checkBudgets } from "@motionpr/comparison";
import { captureProject, startProjectServers } from "../api.ts";
import { loadConfig } from "../config/load.ts";
import { printAccessibility, printBudgets, printCaptureSummary } from "../output/format.ts";
import { abortSignal, onCleanup } from "../runtime/signals.ts";
import {
  assertBrowsersInstalled,
  banner,
  browserList,
  captureProgress,
  cwdOf,
  forEachEngine,
  makeTerminal,
  parseWorkers,
  printJson,
  selectBrowsers,
  type GlobalOptions,
} from "./shared.ts";

export interface CaptureCommandOptions extends GlobalOptions {
  output?: string;
  scenario?: string[];
  viewport?: string[];
  project?: string[];
  /** `--browser`: engine names, comma lists or `all` (repeatable). */
  browser?: string[];
  headed?: boolean;
  debug?: boolean;
  webServer?: boolean;
  /** `--shard <index>/<total>`: capture one part of the scenario runs. */
  shard?: string;
  /** `--workers <n>`: scenario runs captured at the same time. */
  workers?: string;
  /** `--parallel`: with several engines, capture with all of them at the same time. */
  parallel?: boolean;
  /** `--accessibility` / `--no-accessibility`: audit reduced motion (default: the config's). */
  accessibility?: boolean;
}

export function viewportFilter(options: {
  viewport?: string[];
  project?: string[];
}): string[] | undefined {
  const all = [...(options.viewport ?? []), ...(options.project ?? [])]
    .flatMap((v) => v.split(","))
    .map((v) => v.trim())
    .filter(Boolean);
  return all.length ? all : undefined;
}

export async function captureCommand(options: CaptureCommandOptions): Promise<number> {
  const t = makeTerminal(options);
  banner(t, "capture");
  selectBrowsers(options.browser, "chromium"); // usage errors before anything else
  const shard = options.shard === undefined ? undefined : parseShard(options.shard);
  const workers = parseWorkers(options.workers);
  const loaded = await loadConfig({
    cwd: cwdOf(options),
    ...(options.config ? { config: options.config } : {}),
    ...(options.env ? { env: options.env } : {}),
  });
  t.debug(`Config ${loaded.file}`);
  const browsers = selectBrowsers(options.browser, loaded.config.browser.name);
  const headless = options.headed || options.debug ? false : loaded.config.browser.headless;
  assertBrowsersInstalled(browsers, loaded.config, headless);
  const multi = browsers.length > 1;
  const parallel = Boolean(options.parallel) && multi;
  if (multi)
    t.step(`Capturing with ${browserList(browsers)}${parallel ? " at the same time" : ""}`);
  if (shard) t.step(`Shard ${shard.index} of ${shard.total}`);
  const viewports = viewportFilter(options);
  const concurrent = (workers ?? loaded.config.capture.concurrency) > 1;
  const servers = await startProjectServers(loaded, {
    enabled: options.webServer !== false,
    signal: abortSignal,
    serverLogger: { info: (m) => t.step(m), output: (l) => t.debug(l) },
    onServers: (stop) => onCleanup(stop),
  });
  interface Captured {
    browser: BrowserName;
    id: string;
    dir: string;
    failed: number;
    budgets: BudgetResult | null;
    accessibility: AccessibilityResult | null;
    json: unknown;
  }
  let results: Captured[];
  try {
    results = await forEachEngine(t, browsers, parallel, async (browserName, out) => {
      if (multi) {
        out.write();
        out.write(`  ${out.c.bold(BROWSER_LABELS[browserName])}`);
      }
      const { bundle, dir } = await captureProject(loaded, {
        browserName,
        ...(options.scenario?.length ? { scenarios: options.scenario } : {}),
        ...(viewports ? { viewports } : {}),
        ...(options.headed || options.debug ? { headless: false } : {}),
        ...(options.debug ? { debug: true } : {}),
        ...(options.output
          ? {
              outputDir: multi
                ? join(resolve(cwdOf(options), options.output), browserName)
                : resolve(cwdOf(options), options.output),
            }
          : {}),
        ...(shard ? { shard } : {}),
        ...(workers ? { workers } : {}),
        ...(options.accessibility !== undefined ? { accessibility: options.accessibility } : {}),
        onAccessibilityPass: () => {
          if (!options.json)
            out.step("Capturing again with prefers-reduced-motion: reduce (accessibility audit)");
        },
        webServer: false,
        signal: abortSignal,
        onEvent: captureProgress(out, { concurrent }),
      });
      const failed = bundle.scenarios.filter((s) => s.status === "failed").length;
      const budgets = checkBudgets(bundle, loaded.config.budgets);
      const accessibility = bundle.accessibility ?? null;
      if (!options.json) {
        printCaptureSummary(out, bundle, dir);
        if (bundle.selection?.shard)
          out.write(
            `  ${out.c.bold("Shard")}     ${describeSelection(bundle.selection)} ${out.c.dim(`· ${bundle.selection.shard.keys.length} of the scenario runs; merge every shard with \`npx motionpr merge\``)}`,
          );
        if (budgets) printBudgets(out, budgets);
        if (accessibility) printAccessibility(out, accessibility);
      }
      return {
        browser: browserName,
        id: bundle.id,
        dir,
        failed,
        budgets,
        accessibility,
        json: {
          id: bundle.id,
          dir,
          browser: { name: browserName, version: bundle.environment.browser.version },
          scenarios: bundle.scenarios.map((s) => ({
            key: s.key,
            status: s.status,
            checkpoints: s.checkpoints.length,
            error: s.error?.message,
          })),
          ...(bundle.selection ? { selection: bundle.selection } : {}),
          ...(budgets ? { budgets } : {}),
          ...(accessibility ? { accessibility } : {}),
        },
      };
    });
  } finally {
    await servers?.stop();
  }
  const json = results.map((r) => r.json);
  if (options.json) printJson(multi ? { captures: json } : json[0]);
  const failed = results.filter((r) => r.failed > 0);
  if (failed.length) {
    t.write();
    for (const r of failed)
      t.fail(
        `${multi ? `${BROWSER_LABELS[r.browser]}: ` : ""}${r.failed} scenario${r.failed === 1 ? "" : "s"} failed during capture.`,
      );
    return 2;
  }
  const overBudget = results.filter((r) => budgetExitCode(r.budgets) === 1);
  const inaccessible = results.filter((r) => accessibilityExitCode(r.accessibility) === 1);
  const engines = (rs: Captured[]) =>
    multi ? ` in ${rs.map((r) => BROWSER_LABELS[r.browser]).join(", ")}` : "";
  if (overBudget.length && !options.json) {
    t.write();
    t.fail(`Over the motion budgets${engines(overBudget)}.`);
  }
  if (inaccessible.length && !options.json) {
    if (!overBudget.length) t.write();
    t.fail(
      `Motion that reduced motion should take away${engines(inaccessible)} (accessibility.failOn: ${inaccessible[0]!.accessibility!.failOn}).`,
    );
  }
  const flag = multi
    ? ` --browser ${browsers.length === 3 ? "all" : browsers.join(",")}`
    : browsers[0] !== loaded.config.browser.name
      ? ` --browser ${browsers[0]}`
      : "";
  if (!options.json)
    t.next(
      shard
        ? [
            `npx motionpr merge <the ${shard.total} shard captures>   # one capture of the whole run`,
          ]
        : [
            `npx motionpr compare${flag}`,
            `npx motionpr baseline accept${flag}   # approve this capture`,
          ],
    );
  return overBudget.length || inaccessible.length ? 1 : 0;
}
