import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, extname, join, relative, resolve } from "node:path";
import { createInterface } from "node:readline";
import type { Page } from "playwright-core";
import {
  BROWSER_LABELS,
  ConfigError,
  MotionprError,
  effectiveBaseURL,
  joinUrl,
  pathExists,
  resolveConfig,
  resolveViewports,
  webServers,
  type BrowserName,
  type ResolvedConfig,
  type ScenarioConfig,
} from "@motionpr/core";
import {
  configSource,
  describeStep,
  isUrlReady,
  recordScenario,
  runCapture,
  scenarioSource,
  scenariosSource,
  storybookScenarios,
  type RecordedSecret,
  type RecorderEvent,
  type ScenarioSource,
  type SourceFormat,
} from "@motionpr/capture";
import { startProjectServers } from "../api.ts";
import { CONFIG_FILENAMES, loadConfig, type LoadedConfig } from "../config/load.ts";
import type { Terminal } from "../output/terminal.ts";
import { abortSignal, onCleanup } from "../runtime/signals.ts";
import {
  assertBrowsersInstalled,
  banner,
  browserList,
  cwdOf,
  makeTerminal,
  printJson,
  selectBrowsers,
  type GlobalOptions,
} from "./shared.ts";

export interface RecordCommandOptions extends GlobalOptions {
  output?: string;
  force?: boolean;
  id?: string;
  browser?: string[];
  /** `390x844`, or the name of a viewport in the config. */
  viewport?: string;
  /** `--no-check`: do not replay the recording. */
  check?: boolean;
  storybook?: boolean;
  story?: string[];
  still?: boolean;
  webServer?: boolean;
}

/** What tests replace: a person using the window. */
export interface RecordDeps {
  drive?: (page: Page) => Promise<void>;
  headless?: boolean;
}

const FORMATS: Record<string, SourceFormat> = {
  ".ts": "ts",
  ".mts": "ts",
  ".js": "js",
  ".mjs": "js",
  ".cjs": "cjs",
  ".json": "json",
};

interface Output {
  file: string;
  format: SourceFormat;
  /** The file is `motionpr.config.*`: a whole config is written. */
  config: boolean;
}

/** Checks `--output` before a browser opens: a recording must not be lost to a bad file name. */
async function outputOf(options: RecordCommandOptions): Promise<Output | null> {
  if (options.output === undefined) return null;
  const file = resolve(cwdOf(options), options.output);
  const format = FORMATS[extname(file).toLowerCase()];
  if (!format)
    throw new MotionprError("CONFIG_INVALID", `--output cannot write "${basename(file)}".`, {
      hint: `Use a file name ending in ${Object.keys(FORMATS).join(", ")}.`,
    });
  if (!options.force && (await pathExists(file)))
    throw new MotionprError("FILE_EXISTS", `${options.output} already exists.`, {
      hint: "Pass --force to replace it, or choose another file.",
    });
  return { file, format, config: CONFIG_FILENAMES.includes(basename(file)) };
}

/** The project's config, or null when there is none: recording works without one. */
async function projectConfig(options: RecordCommandOptions): Promise<LoadedConfig | null> {
  const load = {
    cwd: cwdOf(options),
    ...(options.config ? { config: options.config } : {}),
    ...(options.env ? { env: options.env } : {}),
  };
  try {
    return await loadConfig(load);
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    if (error.code === "CONFIG_NOT_FOUND" && !options.config) return null;
    // A new config may have no scenario yet: recording is how it gets its first.
    if (error.issues.length && error.issues.every((i) => i.path === "scenarios"))
      return loadConfig({ ...load, overrides: { scenarios: [{ id: "recording", path: "/" }] } });
    throw error;
  }
}

/** `/pricing`, `localhost:3000` or a full URL. */
export function recordUrl(arg: string | undefined, baseURL: string | undefined): string {
  if (arg && /^https?:\/\//i.test(arg)) return new URL(arg).href;
  if (arg && /^(localhost|[\w-]+(\.[\w-]+)+|\[[\da-f:]+\])(:\d+)?([/?#]|$)/i.test(arg))
    return new URL(`http://${arg}`).href;
  if (arg && /^[a-z][a-z\d+.-]*:/i.test(arg))
    throw new MotionprError("CONFIG_INVALID", `Cannot record ${arg}: pass an http(s) URL.`);
  if (baseURL) return joinUrl(baseURL, arg ?? "/");
  throw new MotionprError(
    "CONFIG_INVALID",
    arg ? `${arg} is a path, and there is no config with a baseURL.` : "Pass the page to record.",
    { hint: "For example: npx motionpr record http://localhost:3000" },
  );
}

function viewportOf(
  value: string | undefined,
  config: ResolvedConfig | null,
): { width: number; height: number; deviceScaleFactor?: number } | undefined {
  if (value === undefined) return undefined;
  const size = /^(\d{3,4})x(\d{3,4})$/i.exec(value);
  if (size) return { width: Number(size[1]), height: Number(size[2]) };
  const known = config ? resolveViewports(config) : [];
  const named = known.find((v) => v.name === value);
  if (named) return named;
  throw new MotionprError("CONFIG_INVALID", `Unknown viewport "${value}".`, {
    hint: `Use a size like 390x844${known.length ? `, or a viewport of the config: ${known.map((v) => v.name).join(", ")}` : ""}.`,
  });
}

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/g;
/** Text that came from the recorded page, safe to print. */
const plain = (text: string) => text.replace(CONTROL, " ");

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

function printEvent(t: Terminal, event: RecorderEvent): void {
  if (event.type === "step") {
    const { step } = event;
    if (step.type !== "capture" && step.type !== "waitForAnimations")
      t.write(`  ${t.c.dim(t.symbols.bullet)} ${plain(describeStep(asResolved(step)))}`);
    return;
  }
  if (event.type === "capture") {
    const { animations, scroll, pixels } = event.motion;
    const moved = [
      ...(animations ? [plural(animations, "animation")] : []),
      ...(scroll ? [scroll === 1 ? "scroll" : `${scroll} scrollers`] : []),
      ...(pixels ? [plural(pixels, "moving picture")] : []),
    ];
    t.write(`  ${t.c.green(t.symbols.ok)} ${t.c.bold(event.label)}  ${t.c.dim(moved.join(" · "))}`);
    return;
  }
  t.warn(plain(event.note.message));
}

/** A recorded step with the schema's defaults, as `describeStep` takes it. */
function asResolved(step: NonNullable<ScenarioConfig["steps"]>[number]) {
  return resolveConfig({
    baseURL: "http://localhost",
    scenarios: [{ id: "step", steps: [step] }],
  }).scenarios[0]!.steps[0]!;
}

interface CheckResult {
  status: "passed" | "failed" | "skipped";
  /** Checkpoints that moved while recording and did not in the replay. */
  still: string[];
  error?: string;
}

/**
 * Replays a recording once, without a window: a scenario that cannot run again, or that finds no
 * motion where the recording did, is better known now than in CI.
 */
async function check(
  scenario: ScenarioConfig,
  secrets: readonly RecordedSecret[],
  moved: readonly string[],
  context: {
    config: ResolvedConfig;
    rootDir: string;
    browserName: BrowserName;
    viewport: { width: number; height: number; deviceScaleFactor: number };
  },
): Promise<CheckResult> {
  const values = new Map(secrets.map((s) => [s.step, process.env[s.env]]));
  if ([...values.values()].some((v) => v === undefined)) return { status: "skipped", still: [] };
  const steps = (scenario.steps ?? []).map((step, i) =>
    step.type === "fill" && values.has(i) ? { ...step, value: values.get(i)! } : step,
  );
  const { width, height, deviceScaleFactor } = context.viewport;
  const baseURL = effectiveBaseURL(context.config);
  const [resolved] = resolveConfig({
    ...(baseURL ? { baseURL } : {}),
    scenarios: [{ ...scenario, steps }],
  }).scenarios;
  const { viewports: _viewports, ...browser } = context.config.browser;
  const config: ResolvedConfig = {
    ...context.config,
    browser: { ...browser, viewport: { width, height }, deviceScaleFactor },
    capture: {
      ...context.config.capture,
      samples: 2,
      frames: { ...context.config.capture.frames, enabled: false },
    },
    scenarios: [resolved!],
  };
  const dir = await mkdtemp(join(tmpdir(), "motionpr-record-"));
  try {
    const { bundle } = await runCapture({
      config,
      rootDir: context.rootDir,
      outputDir: join(dir, "capture"),
      browserName: context.browserName,
      headless: true,
      signal: abortSignal,
    });
    const result = bundle.scenarios[0]!;
    const still = result.checkpoints
      .filter(
        (c) =>
          moved.includes(c.label) &&
          !c.animations.length &&
          !c.scrollMotion.length &&
          !c.pixelMotion?.some((p) => p.samples.length > 0),
      )
      .map((c) => c.label);
    return {
      status: result.status === "passed" ? "passed" : "failed",
      still,
      ...(result.error ? { error: result.error.message } : {}),
    };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function write(
  output: Output,
  list: readonly ScenarioSource[],
  config: { baseURL?: string; viewport?: { width: number; height: number } },
): Promise<void> {
  const { format } = output;
  await mkdir(dirname(output.file), { recursive: true });
  await writeFile(
    output.file,
    output.config && format !== "json"
      ? configSource(list, { ...config, format })
      : scenariosSource(list, format),
  );
}

/** How a config uses the written file. */
function printUsage(t: Terminal, output: Output, cwd: string, only: string | null): void {
  const shown = relative(cwd, output.file) || basename(output.file);
  t.success(`Wrote ${shown}`);
  if (!output.config) {
    const from = `./${shown.replace(/\\/g, "/").replace(/\.(ts|mts)$/, "")}`;
    t.hint("Add it to motionpr.config.ts:");
    t.hint(
      output.format === "json"
        ? `import recorded from "${from}" with { type: "json" };`
        : `import recorded from "${from}";`,
    );
    t.hint("export default defineConfig({ …, scenarios: [...recorded] });");
  }
  t.next([`npx motionpr run${only ? ` -s ${only}` : ""}`]);
}

async function recordStorybook(
  t: Terminal,
  options: RecordCommandOptions,
  url: string,
  context: { config: ResolvedConfig; rootDir: string },
  output: Output | null,
  browserName: BrowserName,
): Promise<number> {
  const spinner = t.json ? null : t.spinner("Reading stories…");
  let result: Awaited<ReturnType<typeof storybookScenarios>>;
  try {
    result = await storybookScenarios({
      url,
      browserName,
      signal: abortSignal,
      ...context,
      ...(options.story?.length
        ? { stories: options.story.flatMap((s) => s.split(",")).filter(Boolean) }
        : {}),
      ...(options.still ? { still: true } : {}),
      onStory: (story, i, total) => spinner?.update(`[${i + 1}/${total}] ${plain(story.title)}`),
    });
  } finally {
    spinner?.stop();
  }
  const { stories, scenarios } = result;
  for (const s of stories) {
    if (s.status === "motion") t.success(`${plain(s.title)}  ${t.c.dim(`${s.moving} moving`)}`);
    else if (s.status === "failed") {
      t.warn(`${plain(s.title)} did not run and was left out`);
      if (s.error) t.hint(plain(s.error));
    } else if (t.verbose) t.write(`  ${t.c.dim(`${t.symbols.bullet} ${plain(s.title)}  still`)}`);
  }
  const still = stories.filter((s) => s.status === "still").length;
  if (still && !options.still)
    t.info(
      `${still === 1 ? "1 story has" : `${still} stories have`} no motion (--still keeps them)`,
    );
  const list = scenarios.map((scenario) => ({ scenario }));
  const baseURL = effectiveBaseURL(context.config);
  if (output && list.length) await write(output, list, baseURL ? { baseURL } : {});
  if (t.json) {
    printJson({ url: result.url, scenarios, stories, output: output?.file ?? null });
    return list.length ? 0 : 2;
  }
  if (!list.length)
    throw new MotionprError("RECORD_FAILED", "No story with motion was found.", {
      hint: "Pass --still to keep stories in which nothing moves.",
    });
  t.write();
  t.success(plural(list.length, "scenario"));
  if (output) printUsage(t, output, cwdOf(options), null);
  else process.stdout.write(`\n${list.map((s) => `${scenarioSource(s)},`).join("\n")}\n`);
  return 0;
}

/** `motionpr record <url>`: writes a scenario from what is done in a browser window. */
export async function recordCommand(
  options: RecordCommandOptions,
  args: string[],
  deps: RecordDeps = {},
): Promise<number> {
  const t = makeTerminal(options);
  banner(t, "record");
  const output = await outputOf(options);
  const loaded = await projectConfig(options);
  const project = loaded?.config ?? null;
  const url = recordUrl(args[0], project ? effectiveBaseURL(project) : undefined);
  const browsers = selectBrowsers(options.browser, project?.browser.name ?? "chromium");
  if (browsers.length > 1)
    throw new MotionprError(
      "CONFIG_INVALID",
      `Record with one browser, not with ${browserList(browsers)}: the scenario runs in all of them.`,
    );
  const browserName = browsers[0]!;
  const size = viewportOf(options.viewport, project);
  const storybook = Boolean(options.storybook || options.story?.length || options.still);
  // Without a config, one is made up: with a baseURL when the result is to be a config.
  const config =
    project ??
    resolveConfig({
      ...(output?.config ? { baseURL: new URL(url).origin } : {}),
      scenarios: [{ id: "recording", url }],
    });
  const headless = storybook || (deps.headless ?? false);
  assertBrowsersInstalled([browserName], config, headless);

  const rootDir = loaded?.rootDir ?? cwdOf(options);

  // Ctrl+C ends the recording; what was recorded is written before the process exits.
  let finished = () => {};
  const done = new Promise<void>((r) => (finished = r));
  const servers =
    loaded && options.webServer !== false && webServers(config).length && !(await isUrlReady(url))
      ? await startProjectServers(loaded, {
          signal: abortSignal,
          serverLogger: { info: (m) => t.step(m), output: (l) => t.debug(l) },
          onServers: (stop) => onCleanup(stop),
        })
      : null;
  const release = onCleanup(() => done);
  try {
    if (storybook)
      return await recordStorybook(t, options, url, { config, rootDir }, output, browserName);
    if (!t.json) {
      t.step(`Recording ${url} in ${BROWSER_LABELS[browserName]}`);
      t.hint("Use the page. Pause until motion is over to give it a checkpoint of its own.");
      t.hint(
        process.stdin.isTTY
          ? "Press Enter here, or close the window, to finish."
          : "Close the window to finish.",
      );
      t.write();
    }
    const moved: string[] = [];
    const terminal = process.stdin.isTTY && !deps.drive ? enter() : null;
    const recording = await recordScenario({
      url,
      config,
      rootDir,
      browserName,
      headless,
      signal: abortSignal,
      ...(options.id ? { id: options.id } : {}),
      ...(size ? { viewport: size } : {}),
      ...(deps.drive ? { drive: deps.drive } : {}),
      ...(terminal ? { until: terminal.pressed } : {}),
      onEvent: (event) => {
        if (event.type === "capture") moved.push(event.label);
        if (!t.json) printEvent(t, event);
      },
    }).finally(() => terminal?.close());
    const { scenario, secrets, notes } = recording;
    if (project && !options.id) scenario.id = freeId(scenario.id, project);
    const list = [{ scenario, secrets }];
    const baseURL = effectiveBaseURL(config);
    if (output)
      await write(output, list, {
        ...(baseURL ? { baseURL } : {}),
        viewport: { width: recording.viewport.width, height: recording.viewport.height },
      });
    const replay: CheckResult =
      options.check === false || abortSignal.aborted
        ? { status: "skipped", still: [] }
        : await check(scenario, secrets, moved, {
            config,
            rootDir,
            browserName,
            viewport: recording.viewport,
          });
    if (t.json) {
      printJson({ scenario, secrets, notes, check: replay, output: output?.file ?? null });
      return replay.status === "failed" ? 2 : 0;
    }
    t.write();
    const steps = scenario.steps ?? [];
    const checkpoints = steps.filter((s) => s.type === "capture").length;
    t.success(
      `Recorded ${plural(steps.length, "step")} and ${plural(checkpoints, "checkpoint")} as "${scenario.id}"`,
    );
    if (replay.status === "passed" && !replay.still.length)
      t.success("Replayed it once: the scenario runs, and the same checkpoints move");
    else if (replay.still.length)
      t.warn(
        `Nothing moved in the replay at ${replay.still.join(", ")}: the motion may depend on timing or on the page's state.`,
      );
    if (output) printUsage(t, output, cwdOf(options), scenario.id);
    else {
      t.hint("Add it to `scenarios` in motionpr.config.ts (or pass -o <file>):");
      process.stdout.write(`\n${scenarioSource(list[0]!)},\n`);
    }
    if (replay.status !== "failed") return 0;
    t.fail(`The scenario does not run again: ${plain(replay.error ?? "unknown error")}`);
    t.hint("Change the step it names, for example its selector, or record it again.");
    return 2;
  } finally {
    release();
    finished();
    await servers?.stop();
  }
}

/** The id, with a number when the config already has a scenario of that name. */
function freeId(id: string, config: ResolvedConfig): string {
  const used = new Set(config.scenarios.map((s) => s.id));
  let out = id;
  for (let n = 2; used.has(out); n++) out = `${id}-${n}`;
  return out;
}

/** Resolves `pressed` when Enter is pressed in the terminal. */
function enter(): { pressed: Promise<void>; close(): void } {
  const lines = createInterface({ input: process.stdin });
  return {
    pressed: new Promise((resolve) => lines.once("line", () => resolve())),
    close: () => lines.close(),
  };
}
