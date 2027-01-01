---
title: Public API
description: The JavaScript and TypeScript API of @erenthedeveloper0/motionpr — configuration, capture, comparison, reports, easing.
---

# Public API

`@erenthedeveloper0/motionpr` has five entry points:

| Import                                | Runs in                | Purpose                                                          |
| ------------------------------------- | ---------------------- | ---------------------------------------------------------------- |
| `@erenthedeveloper0/motionpr`         | Node.js ≥ 22.12        | Configuration helpers and the engine the CLI uses                |
| `@erenthedeveloper0/motionpr/gsap`    | the browser (your app) | The GSAP adapter; see [GSAP](../integrations/gsap.md)            |
| `@erenthedeveloper0/motionpr/animejs` | the browser (your app) | The Anime.js adapter; see [Anime.js](../integrations/animejs.md) |
| `@erenthedeveloper0/motionpr/motion`  | the browser (your app) | The Motion adapter; see [Motion](../integrations/motion.md)      |
| `@erenthedeveloper0/motionpr/lottie`  | the browser (your app) | The Lottie adapter; see [Lottie](../integrations/lottie.md)      |
| `@erenthedeveloper0/motionpr/lenis`   | the browser (your app) | The Lenis adapter; see [Lenis](../integrations/lenis.md)         |

Everything is ESM with bundled type declarations.

## Configuration

### `defineConfig(config)`

Identity function that gives `motionpr.config.ts` types and completion. Accepts a
`MotionprConfig` object or a `ConfigFactory` (`({ env, ci }) => MotionprConfig | Promise<…>`).

### `defineScenario(scenario)` / `defineSteps(steps)`

Identity helpers for declaring a `ScenarioConfig` or a `Step[]` in separate modules.

### `loadConfig(options?)`

```ts
const { config, file, rootDir, paths } = await loadConfig({ cwd, config, env, overrides });
```

`LoadConfigOptions`: `cwd`, `config` (explicit path), `env`, `overrides`.
Finds and loads the config file (TypeScript via jiti), evaluates function configs, applies
`environments`, `MOTIONPR_BASE_URL`/`MOTIONPR_BROWSER_PATH` and `overrides`, and validates.
Returns a `LoadedConfig`. Throws `ConfigError`.

### `resolveConfig(input, options?)`

Validates a raw config object and applies defaults. Returns a `ResolvedConfig`. Options:
`{ file, env, envVars, overrides }`.

## Running captures and comparisons

### `captureProject(loaded, options?)`

The `motionpr capture` behaviour: starts `webServer`s, runs all scenarios, writes the capture to
`.motionpr/captures/<browser>/<id>`, marks it that engine's latest and prunes old captures.
Returns a `ProjectCapture` (`{ bundle, dir }`). `CaptureProjectOptions`: `browserName`,
`scenarios`, `viewports`, `headless`, `debug`, `outputDir`, `webServer`, `signal`, `onEvent`,
`serverLogger`, `onServers`, `shard` and `workers` (as in `CaptureOptions`; since `0.7.0-alpha`).

Since `0.8.0-alpha`: `accessibility` (default: the config's `accessibility.enabled`) runs the
[reduced-motion audit](../configuration/accessibility.md) after the capture: the same scenarios
captured again with `prefers-reduced-motion: reduce` and checked with `auditReducedMotion`; the
result is stored in the capture as `bundle.accessibility` (an `AccessibilityResult`).
`onAccessibilityPass` is called before that second capture starts; its progress comes through
`onEvent`, with scenario keys ending in `· reduced motion`.

### `startProjectServers(loaded, options?)`

Starts the configured web servers once (for several captures, e.g. one per engine) and returns
`{ stop() }`, or `null` when none are configured or `enabled` is `false`. Pass
`webServer: false` to `captureProject` while they run.

### `runCapture(options)`

Lower level: captures with an already resolved config into `outputDir` without managing servers.
`CaptureOptions`: `config`, `rootDir`, `outputDir`, `browserName` (`chromium`, `firefox` or
`webkit`; default `config.browser.name`), `scenarios`, `viewports`, `headless`, `debug`, `signal`,
`onEvent`, `id`, `browser` (reuse a Playwright `Browser`; its engine is used, and a different
`browserName` throws `BROWSER_MISMATCH`), `git` (`{ commit?, branch? }` to record as `project.git`
for a capture of another checkout, as `run --against` does; since `0.7.0-alpha`), `shard`
(`{ index, total }`: capture that contiguous part of the selected scenario runs, recorded as
`selection.shard`, as `--shard` does) and `workers` (scenario runs at the same time, instead of
`capture.concurrency`, without changing the config hash); both since `0.7.0-alpha`. Returns a
`CaptureOutcome`. `onEvent` receives `CaptureEvent`s (`scenario:start`, `step`, `checkpoint`,
`scenario:end`, `diagnostic`, `browser`, `debug`).

### `compareDirs(options)` and `compareCaptures(options)`

```ts
const { result } = await compareDirs({
  baselineDir,
  candidateDir,
  config: config.comparison,
  outputDir,
});
const result = await compareCaptures({
  baseline: { dir, bundle },
  candidate: { dir, bundle },
  config,
  outputDir,
});
```

`compareDirs` (`CompareDirsOptions`) reads both capture directories; `compareCaptures`
(`CompareOptions`) takes loaded bundles. Both return a `ComparisonResult` and write
`comparison.json` plus diff images when `outputDir` is set.

Captures of two engines throw `BROWSER_MISMATCH` unless you pass `allowCrossBrowser: true`. The
result then has `crossBrowser: true`, and changes of the kinds in `ENGINE_DEPENDENT_CHANGES`
(`start`, `trajectory`, `size`, `keyframes` and the scroll kinds), visual changes and trigger
latency are graded `uncertain`, unless `comparison.severity` sets their rule explicitly.

### `exitCodeFor(result)`

`0` when the comparison is within thresholds, `1` otherwise.

### `checkBudgets(bundle, budgets)`

Checks a `CaptureBundle` against the [motion budgets](../configuration/budgets.md) of a resolved
config (`loaded.config.budgets`, a `ResolvedConfig["budgets"]`) and returns a `BudgetResult`
(`{ status, failOn, rules, checked, counts, findings }`, each finding a `BudgetFinding`), or
`null` when the config sets no budget. It needs no baseline and writes nothing; `status` is
`failed` when a finding reaches `budgets.failOn`, which is when `motionpr run` and `capture` exit
`1`. Since `0.7.0-alpha`.

```ts
const loaded = await loadConfig();
const { bundle } = await captureProject(loaded);
const budgets = checkBudgets(bundle, loaded.config.budgets);
if (budgets?.status === "failed") process.exitCode = 1;
```

### `auditReducedMotion(options)`

The rules of the [reduced-motion audit](../configuration/accessibility.md) (since `0.8.0-alpha`):
checks a capture made with `prefers-reduced-motion: reduce` and returns an `AccessibilityResult`
(`{ status, failOn, rules, thresholds, checked, failedScenarios, counts, findings }`, each finding
an `AccessibilityFinding` with its `rule`, `wcag` criterion, element, `distance`, `speed` and
`fullMotion`). `AuditOptions`: `reduced` (the reduced-motion `CaptureBundle`), `full` (the
full-motion capture of the same scenarios, or `null`) and `config`
(`loaded.config.accessibility`). It writes nothing; `captureProject` calls it when the audit is on.

```ts
const loaded = await loadConfig();
const { bundle } = await captureProject(loaded, { accessibility: true });
for (const f of bundle.accessibility?.findings ?? [])
  console.log(`${f.scenario} › ${f.checkpoint}: ${f.message} (WCAG ${f.wcag})`);
```

### `writeReport(options)` and `generateReport(options)`

`writeReport` (`WriteReportOptions`) writes the HTML report with the bundled viewer:

```ts
await writeReport({
  outputDir,
  candidate: { dir, bundle },
  baseline: { dir, bundle },
  comparison: { dir, result },
});
```

`generateReport` (`GenerateReportOptions`) is the same with an explicit `template` string. Both
return a `GeneratedReport` (`{ indexPath, assets, bytes, previews, skippedPreviews, summaryPath }`).
Pass `budgets` (a `BudgetResult`) to show budget findings in the report; it becomes
`ReportData.budgets` (since `0.7.0-alpha`).

Since `0.7.0-alpha`: `previews` (`writeReport`: `loaded.config.previews`;
`generateReport`: `{ max, size, crop }`) writes an [animated preview](../ci/animated-previews.md)
of each changed checkpoint to `previews/`, returned as `previews` (`ReportPreview[]`: `file`
relative to the output directory, `scenario`, `checkpoint`, `severity`, `time`, `width`,
`height`, `frames`, `bytes`) and `skippedPreviews` (`SkippedPreview[]`, with a
`PreviewSkipReason`: `no-frames`, `jpeg-frames` or `limit`). `summary` is the Markdown written to
`summary.md` before the previews (`summaryPath`); `writeReport` writes the comparison's (or the
capture's) summary, the budget findings and (since `0.8.0-alpha`) the candidate's reduced-motion
audit when it is left out, `generateReport` writes no `summary.md` then. The report shows the
audit from `candidate.bundle.accessibility`.

### `startWebServers(servers, options)`

Starts `webServer` entries and waits for readiness; returns `{ urls, stop() }`.

### `installBrowsers(options?)`

Runs Playwright's installer for the given engines (`{ browsers, withDeps, onlyShell, force,
dryRun }`; `browsers` defaults to `["chromium"]`); resolves to the exit code.

### `launchBrowser(config, options?)` / `isBrowserInstalled(name, options?)`

`launchBrowser` starts one engine (`{ browserName, headless }`, default `config.browser.name`)
with the launch settings that belong to it, and throws `BROWSER_NOT_INSTALLED`,
`BROWSER_DEPENDENCIES_MISSING` or `BROWSER_LAUNCH_FAILED` with an actionable hint; it never
starts another engine instead. `isBrowserInstalled` tells whether Playwright's build of an
engine is downloaded (for headless Chromium, the headless shell counts).

### `recordScenario(options)`

Records a scenario as [`motionpr record`](../cli/record.md) does (since `0.9.0-alpha`): opens
`url` in a window and resolves to a `Recording` when the window is closed. `drive` uses the page
instead of a person.

```ts
import { writeFile } from "node:fs/promises";
import { recordScenario, scenariosSource } from "@erenthedeveloper0/motionpr";

const { scenario, secrets, notes } = await recordScenario({
  url: "http://localhost:3000",
  headless: true,
  drive: async (page) => {
    await page.getByRole("button", { name: "Menu" }).click();
  },
});
await writeFile("motion/menu.ts", scenariosSource([{ scenario, secrets }], "ts"));
```

`RecordScenarioOptions`: `url`, `config` (a `ResolvedConfig`: browser settings, adapters,
`identity`, `ignore` and `baseURL`), `rootDir`, `id`, `browserName`, `browser`, `headless` (default
`false`), `viewport`, `signal` and `until` (end the recording when they fire or resolve; what was
recorded is returned), `onEvent` and `drive`. `Recording`: `scenario`, `secrets`
(`RecordedSecret[]`: the `step` whose value stayed in the page, and the `env` variable to read),
`notes` (`RecordingNote[]`: `code`, `message`, `step?`), `browser` and `viewport`. `onEvent`
receives `RecorderEvent`s (`step`, `capture`, `note`). Throws `RECORD_FAILED` when the page cannot
be opened.

### `storybookScenarios(options)`

Opens the stories of a [Storybook](../integrations/storybook.md) (since `0.9.0-alpha`) and returns
`StorybookScenarios`: `url`, `scenarios` and `stories` (`StorybookStory[]`: `id`, `title`,
`status` (`motion`, `still` or `failed`), `moving`, `error?`). `StorybookOptions`: `url`, `stories`
(ids or titles, with `*`), `still`, `config`, `rootDir`, `browserName`, `browser`, `headless`,
`workers` (default 4), `signal`, `onStory`.

### `scenariosSource(list, format)`

The module `motionpr record -o` writes: `list` holds `ScenarioSource`s (`{ scenario, secrets? }`),
`format` is a `SourceFormat` (`"ts"`, `"js"`, `"cjs"` or `"json"`). Secrets become
`process.env.… ?? ""` (empty strings in JSON).

### `checkAdapter(options)`

The adapter conformance suite behind [`motionpr adapter check`](../cli/adapter.md) (since
`0.5.0-alpha`): checks an adapter against [adapter protocol 2](custom-adapters.md#protocol-2) in a
real browser and resolves to an `AdapterCheckReport`.

```ts
const report = await checkAdapter({ page: "./test/motion.html", browserName: "webkit" });
report.passed; // no check failed (warnings and skipped checks do not fail)
report.checks; // [{ id, title, status: "pass" | "warn" | "fail" | "skip", summary, details }]
```

`AdapterCheckOptions`: `page` (an `http(s)` URL, or a local HTML file served from its folder),
`adapter` (the name; default the only one the page registers), `script` (injected before page
scripts), `browserName` (default `chromium`), `browser` (reuse a Playwright `Browser`),
`headless`, `timeout` (ms, default 10 000), `cwd`. `AdapterCheckReport`: `page`, `url`,
`browser`, `browserVersion`, `adapter` (an `AdapterCheckSubject`: `name`, `protocol`, `version`,
`supportedRange`, `capabilities`; `null` when nothing registered), `checks`
(`AdapterCheckResult[]`, in `ADAPTER_CHECKS` order), `passed`, `counts`. Throws
`ADAPTER_CHECK_FAILED` when the page cannot be loaded, or several adapters register and none is
named; every other problem is a failed check.

## Browsers and storage

| Export                                   | Description                                                                               |
| ---------------------------------------- | ----------------------------------------------------------------------------------------- |
| `BROWSER_NAMES`                          | `["chromium", "firefox", "webkit"]`                                                       |
| `BrowserName`                            | `"chromium" \| "firefox" \| "webkit"`                                                     |
| `parseBrowserSelection(value, fallback)` | `--browser` values (names, comma lists, `all`) → `BrowserName[]`; throws on unknown names |
| `browserPaths(paths, browser)`           | `BrowserPaths`: an engine's `baseline`, `captures`, `comparison` and `report` directories |
| `resolveBaselineDir(paths, browser)`     | The engine's approved baseline (`{ dir, legacy }`), also in the 0.1 layout, or `null`     |
| `BrowserCapabilities`                    | The type of `environment.capabilities`                                                    |
| `ENGINE_DEPENDENT_CHANGES`               | Change kinds graded `uncertain` in a cross-browser comparison                             |

```ts
import {
  browserPaths,
  loadConfig,
  parseBrowserSelection,
  captureProject,
} from "@erenthedeveloper0/motionpr";

const loaded = await loadConfig();
for (const browserName of parseBrowserSelection("all", loaded.config.browser.name)) {
  const { dir } = await captureProject(loaded, { browserName });
  console.log(browserName, dir, browserPaths(loaded.paths, browserName).baseline);
}
```

## Reading data

### `readCaptureBundle(dir)` / `parseCaptureBundle(json, source?)`

Read and validate `capture.json` (with migrations); throw `SchemaError` with issue paths.

### `readComparisonResult(dir)` / `parseComparisonResult(json, source?)`

The same for `comparison.json`.

### `CAPTURE_SCHEMA_VERSION`, `COMPARISON_SCHEMA_VERSION`

Current format versions (both `2`). See [Capture serialization](capture-serialization.md).

### `animationInterval(record)`

Window-relative interval of an `AnimationRecord` (`start`, `windowStart`, `windowEnd`,
`activeStart`, `activeEnd`, `infinite`), handling delay, iterations and reversed playback.

## Easing and values

| Function                      | Description                                                                                           |
| ----------------------------- | ----------------------------------------------------------------------------------------------------- |
| `parseCssEasing(value)`       | Parses any CSS easing (`linear`, keywords, `cubic-bezier()`, `steps()`, `step-start/end`, `linear()`) |
| `evaluateCssEasing(value, x)` | Output progress at input `x` (matches Chromium to 1e-4)                                               |
| `sampleEasing(value, count?)` | Evenly spaced samples (default 65)                                                                    |
| `compareEasingSamples(a, b)`  | Max/mean deviation, where it occurs, overshoot flags                                                  |
| `decomposeTransform(value)`   | `matrix()`/`matrix3d()` → translate, scale, rotate, skew                                              |

## Errors

| Class           | When                                                              |
| --------------- | ----------------------------------------------------------------- |
| `MotionprError` | Base class: `code` (`MotionprErrorCode`) and an actionable `hint` |
| `ConfigError`   | Config not found, failed to load, or invalid (`file`, `issues`)   |
| `SchemaError`   | Invalid or newer capture/comparison files (`issues`)              |

## Constants

- `MOTIONPR_VERSION`: the package version.
- `SEVERITY_RULES`: rule names accepted by `comparison.severity`.
- `BUDGET_RULES`: rule names accepted by `budgets.severity` (`max-duration`, `max-concurrent`,
  `duration`, `easing`, `layout-property`).
- `ACCESSIBILITY_RULES`: rule names accepted by `accessibility.severity` (`large-translation`,
  `zoom`, `scroll-linked`, `smooth-scroll`, `autoplay-loop`), and `ACCESSIBILITY_WCAG`: the WCAG
  success criterion of each (`{ id, name }`). Since `0.8.0-alpha`.
- `PROTOCOL_VERSION`: the adapter protocol this MotionPR implements (`2`), and
  `SUPPORTED_PROTOCOLS`: the ones its agent accepts from adapters (`[1, 2]`). See
  [Custom adapters](custom-adapters.md#protocol-2).
- `ADAPTER_CHECKS`: the conformance suite's checks (`{ id, title }`, in report order; the ids,
  `AdapterCheckId`, are stable).

## Types

Configuration: `MotionprConfig` (input), `ResolvedConfig` (with defaults), `ConfigContext`,
`ConfigFactory`, `ScenarioConfig`, `Step`, `StepType`, `WebServerConfig`, `ViewportConfig`,
`ComparisonConfig`, `SeverityRule`, `SeverityOverride`, `IgnoreRegion`, `BudgetsConfig`,
`BudgetRule`, `AccessibilityConfig`, `AccessibilityRule`, `PreviewsConfig`, `BrowserName`,
`BrowserPaths`, `BrowserCapabilities`.

Capture data: `CaptureBundle`, `ScenarioResult`, `Checkpoint`, `AnimationRecord`, `FrameSample`,
`FilmstripFrame`, `ElementIdentity`, `EasingDescriptor`, `Timing`, `PropertyTrack`, `Diagnostic`,
`SpringRecord` (an animation's spring, since `0.8.0-alpha`).

Comparison data: `ComparisonResult`, `ScenarioComparison`, `CheckpointComparison`,
`AnimationComparison`, `Change`, `ChangeKind`, `Difference`, `Severity`, `Measurement`.

Budgets: `BudgetResult`, `BudgetFinding`, `BudgetSeverity` (`critical`, `warning`, `info`).

Reduced-motion audit: `AccessibilityResult`, `AccessibilityFinding`, `AccessibilitySeverity`
(`critical`, `warning`, `info`).

Animated previews: `ReportPreview`, `SkippedPreview`, `PreviewSkipReason`.

Report: `ReportData`. Errors: `MotionprErrorCode`.

Adapters: `MotionprAdapter`, `AdapterAnimation`, `AdapterClaim` (what `claims()` returns),
`AdapterSpring` (the spring an animation or a claim declares, since `0.8.0-alpha`),
`ScrollState` (what `scrollStates()` reports); see [Custom adapters](custom-adapters.md). The
conformance suite: `AdapterCheckOptions`, `AdapterCheckReport`, `AdapterCheckResult`,
`AdapterCheckStatus`, `AdapterCheckSubject`, `AdapterCheckId`.

## Example: a custom CI step

```ts
import {
  loadConfig,
  captureProject,
  compareDirs,
  writeReport,
  exitCodeFor,
} from "@erenthedeveloper0/motionpr";

const loaded = await loadConfig();
const capture = await captureProject(loaded, { scenarios: ["checkout-*"] });
const { result, baseline } = await compareDirs({
  baselineDir: loaded.paths.baseline,
  candidateDir: capture.dir,
  config: loaded.config.comparison,
  outputDir: `${loaded.paths.data}/comparison`,
});
await writeReport({
  outputDir: loaded.paths.report,
  candidate: capture,
  baseline: { dir: loaded.paths.baseline, bundle: baseline },
  comparison: { dir: `${loaded.paths.data}/comparison`, result },
});
process.exitCode = exitCodeFor(result);
```

## Motion record types (schema v2)

| Export                                                                            | Description                                                                                                |
| --------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `TimelineRecord`                                                                  | A GSAP/Anime.js timeline in a checkpoint: duration, iterations, labels, children                           |
| `ScrollMotionRecord`, `ScrollSample`                                              | How a scroller (Lenis or native) moved, sample by sample                                                   |
| `PixelMotionRecord`, `PixelSample`                                                | How the picture of a canvas or video moved, sample by sample ([Pixel motion](../features/pixel-motion.md)) |
| `ScrollLink`                                                                      | Where a scroll-linked animation runs in the scroll (since 0.4)                                             |
| `MotionCorrelation`                                                               | An animation that ran while a scroller moved (`scroll-linked` or `overlap`)                                |
| `Provenance`                                                                      | `declared` / `observed` / `inferred` / `unavailable`, per recorded field                                   |
| `AdapterStatus`                                                                   | Adapter health recorded per scenario                                                                       |
| `ScrollComparison`, `ScrollMetrics`, `TimelineComparison`                         | Comparison results for scroll and timelines                                                                |
| `PixelComparison`, `PixelMetrics`                                                 | Comparison results for canvases and videos                                                                 |
| `AdapterTimeline`, `AdapterScrollTrack`, `AdapterCapability`, `AdapterDiagnostic` | Adapter contract types for custom adapters                                                                 |
| `AdapterScrollLink`                                                               | Resolved scroll positions a custom adapter reports (since 0.4)                                             |
| `SUPPORTED_ENGINE_RANGES`                                                         | Tested version ranges of the first-party adapters (`gsap`, `animejs`, `motion`, `lottie`, `lenis`)         |
