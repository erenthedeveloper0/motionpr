import {
  BROWSER_LABELS,
  MOTIONPR_VERSION,
  MotionprError,
  parseBrowserSelection,
  type BrowserName,
  type Diagnostic,
  type ResolvedConfig,
} from "@motionpr/core";
import { isBrowserInstalled, launchOptionsFor, type CaptureEvent } from "@motionpr/capture";
import { Terminal, formatDuration, isCI, type Spinner } from "../output/terminal.ts";

export interface GlobalOptions {
  config?: string;
  cwd?: string;
  env?: string;
  json?: boolean;
  quiet?: boolean;
  verbose?: boolean;
  color?: boolean;
  ci?: boolean;
}

/**
 * Engines a command runs with: `--browser` (repeatable, comma lists, `all`), else the
 * MOTIONPR_BROWSER environment variable, else the config's `browser.name`. Unknown names are an
 * error; nothing falls back to Chromium.
 */
export function selectBrowsers(
  value: string | readonly string[] | undefined,
  fallback: BrowserName,
): BrowserName[] {
  const given = typeof value === "string" ? [value] : (value ?? []);
  const env = process.env.MOTIONPR_BROWSER?.trim();
  return parseBrowserSelection(given.length ? given : env ? [env] : [], fallback);
}

export function browserList(names: readonly BrowserName[]): string {
  const labels = names.map((n) => BROWSER_LABELS[n]);
  return labels.length <= 1
    ? (labels[0] ?? "")
    : `${labels.slice(0, -1).join(", ")} and ${labels.at(-1)}`;
}

/**
 * Fails before anything runs when a selected engine's Playwright build is missing, naming every
 * missing engine and the command that installs them. Engines launched from a configured channel
 * or binary are checked when they launch instead.
 */
export function assertBrowsersInstalled(
  browsers: readonly BrowserName[],
  config: ResolvedConfig,
  headless = config.browser.headless,
): void {
  const missing = browsers.filter((b) => {
    const options = launchOptionsFor(config, b);
    if (options.executablePath || options.channel) return false;
    return !isBrowserInstalled(b, { headless });
  });
  if (!missing.length) return;
  throw new MotionprError(
    "BROWSER_NOT_INSTALLED",
    `${browserList(missing)} for MotionPR ${missing.length === 1 ? "is" : "are"} not installed.`,
    {
      hint: `Run \`npx motionpr install ${missing.join(" ")}\` (add --with-deps on Linux CI). Nothing was captured: MotionPR never substitutes another browser.`,
    },
  );
}

/** Exit code of several runs: any error (2) wins over a regression (1) over success (0). */
export function combineExitCodes(codes: readonly number[]): number {
  if (codes.some((c) => c === 2)) return 2;
  if (codes.some((c) => c === 1)) return 1;
  return codes.some((c) => c !== 0) ? 2 : 0;
}

export function makeTerminal(options: GlobalOptions): Terminal {
  return new Terminal({
    json: options.json ?? false,
    quiet: options.quiet ?? false,
    verbose: options.verbose ?? false,
    ...(options.color === false ? { color: false } : {}),
    ci: options.ci ?? isCI(),
  });
}

export function cwdOf(options: GlobalOptions): string {
  return options.cwd ?? process.cwd();
}

export function printJson(value: unknown): void {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

export function banner(t: Terminal, title: string): void {
  if (!t.json) t.header(title, MOTIONPR_VERSION);
}

/** Renders capture progress: one spinner per scenario, diagnostics in verbose mode. */
/**
 * Progress lines for a capture. With `concurrent` (several scenario runs at once), each run gets a
 * line when it starts and one when it ends, with its own counts; otherwise one spinner follows
 * the current run.
 */
export function captureProgress(
  t: Terminal,
  options: { concurrent?: boolean } = {},
): (event: CaptureEvent) => void {
  const runs = new Map<
    string,
    { spinner: Spinner | null; checkpoints: number; animations: number }
  >();
  return (event) => {
    switch (event.type) {
      case "browser":
        t.debug(`${BROWSER_LABELS[event.name]} ${event.version}`);
        break;
      case "scenario:start": {
        const label = `${t.c.dim(`[${event.index + 1}/${event.total}]`)} ${event.key}`;
        let spinner: Spinner | null = null;
        if (options.concurrent) t.step(label);
        else spinner = t.spinner(label);
        runs.set(event.key, { spinner, checkpoints: 0, animations: 0 });
        break;
      }
      case "step":
        runs.get(event.key)?.spinner?.update(`${t.c.dim(`${event.key} ›`)} ${event.description}`);
        break;
      case "checkpoint": {
        const run = runs.get(event.key);
        if (run) {
          run.checkpoints++;
          run.animations += event.animations;
        }
        break;
      }
      case "scenario:end": {
        const run = runs.get(event.key) ?? { spinner: null, checkpoints: 0, animations: 0 };
        runs.delete(event.key);
        const { checkpoints, animations } = run;
        const detail = t.c.dim(
          `${checkpoints} checkpoint${checkpoints === 1 ? "" : "s"} · ${animations} animation${animations === 1 ? "" : "s"} · ${formatDuration(event.durationMs)}`,
        );
        if (event.status === "passed") {
          if (run.spinner) run.spinner.succeed(`${event.key}  ${detail}`);
          else t.success(`${event.key}  ${detail}`);
        } else {
          if (run.spinner) run.spinner.fail(`${event.key}  ${t.c.red("failed")}`);
          else t.fail(`${event.key}  ${t.c.red("failed")}`);
          if (event.error) t.hint(event.error);
        }
        break;
      }
      case "diagnostic":
        logDiagnostic(t, event.diagnostic);
        break;
      case "debug":
        t.debug(event.message);
        break;
    }
  };
}

/** `--workers <n>`: a positive integer, or undefined when not given. */
export function parseWorkers(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > 16)
    throw new MotionprError("CONFIG_INVALID", `Invalid --workers "${value}".`, {
      hint: "Use a whole number from 1 to 16.",
    });
  return n;
}

/**
 * Runs `work` for every engine: one after another, or with `parallel` all at once, each writing
 * to its own buffered terminal that is printed in engine order as soon as the engines before it
 * are done. Results come back in engine order; the first error is thrown once every engine has
 * finished and printed.
 */
export async function forEachEngine<T>(
  t: Terminal,
  browsers: readonly BrowserName[],
  parallel: boolean,
  work: (browser: BrowserName, t: Terminal) => Promise<T>,
): Promise<T[]> {
  if (!parallel || browsers.length < 2) {
    const out: T[] = [];
    for (const browser of browsers) out.push(await work(browser, t));
    return out;
  }
  const terminals = browsers.map(() => t.buffered());
  const settled = browsers.map((browser, i) =>
    work(browser, terminals[i]!).then(
      (value) => ({ ok: true as const, value }),
      (error: unknown) => ({ ok: false as const, error }),
    ),
  );
  const out: T[] = [];
  let failure: { error: unknown } | null = null;
  for (let i = 0; i < browsers.length; i++) {
    const result = await settled[i]!;
    terminals[i]!.flush();
    if (result.ok) out.push(result.value);
    else failure ??= { error: result.error };
  }
  if (failure) throw failure.error;
  return out;
}

function logDiagnostic(t: Terminal, d: Diagnostic): void {
  if (d.level === "error") t.debug(`error ${d.code}: ${d.message}`);
  else t.debug(`${d.level} ${d.code}: ${d.message}`);
}
