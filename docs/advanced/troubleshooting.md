---
title: Troubleshooting
description: Fixes for the problems people hit most often.
---

# Troubleshooting

Start with:

```bash
npx motionpr doctor
```

It checks Node.js, every browser engine, the config, output-directory permissions, the
baselines, your web server and every configured adapter, and prints a fix next to every problem.
`npx motionpr doctor --browser all` launches all three engines.

## "Chromium (or Firefox, or WebKit) for MotionPR is not installed"

```bash
npx motionpr install                 # the configured engine
npx motionpr install firefox webkit  # the engines the message names
```

MotionPR never runs another engine instead: nothing is captured until the requested engine is
installed.

Behind a proxy, set `HTTPS_PROXY`. To download from a mirror, set `PLAYWRIGHT_DOWNLOAD_HOST`. To
install into a custom location (for example a CI cache), set `PLAYWRIGHT_BROWSERS_PATH`, both when
installing and when running. To use an installed Chrome instead, set `browser.channel: "chrome"`
or `browser.executablePath` (or the `MOTIONPR_BROWSER_PATH` environment variable).

## Browser launch fails on Linux ("the system libraries it needs are missing")

```bash
npx motionpr install --with-deps            # the configured engine
npx motionpr install webkit --with-deps     # name the engine from the message
```

This installs the system packages the engine needs and requires root. WebKit needs the most
(GStreamer, libsoup, WOFF2 and others) and only Playwright's supported Ubuntu and Debian releases
are covered. In Docker, the official Playwright images (`mcr.microsoft.com/playwright`) already
include them for every engine.

## "No approved firefox baseline" although a baseline exists

Baselines are per engine. A Chromium baseline is never used for a Firefox run: approve the first
Firefox capture with `npx motionpr baseline accept --browser firefox`. `npx motionpr baseline
status` shows which engines have one.

## "The baseline … was captured with Chromium, the candidate with Firefox"

`compare` refuses captures from two engines (`BROWSER_MISMATCH`). Compare each engine with its own
baseline, or add `--cross-browser` (or `--against <browser>`) to compare engines on purpose.

## Firefox or WebKit start times look coarse

Both report time in 1 ms steps, and headless WebKit on macOS renders at 30 fps. Captures note it
(`COARSE_TIMERS`, `LOW_FRAME_RATE`); start offsets are compared with a two-frame tolerance. See
[Browser support](../browsers/support.md#how-the-engines-differ).

## "Something is already serving http://localhost:3000"

MotionPR will not start a second server on a busy port. Stop the running server, or let MotionPR
use it:

```ts
webServer: { command: "npm run dev", url: "http://localhost:3000", reuseExistingServer: true }
```

The generated config uses `reuseExistingServer: !process.env.CI`: reuse locally, always start fresh
in CI.

With `run --against`, MotionPR serves the base commit and then the current checkout on that URL
itself, so a running server is never reused: stop it first.

## `--against`: "No commit … in this repository" (`GIT_REF_NOT_FOUND`)

The ref is not in this clone. A remote branch needs a fetch (`git fetch origin main`); in GitHub
Actions, `actions/checkout` fetches one commit by default, so check out with `fetch-depth: 0` (or
fetch the base branch in a step before MotionPR). MotionPR says when the clone is shallow. Refs
that start with `-` are refused before git runs.

## `--against`: "Installing the base commit's dependencies failed" (`INSTALL_FAILED`)

The error shows the command, where it ran and its last output. `against.install: "auto"` runs the
frozen install of the lockfile it finds; set `against.install` to the command your project uses,
or to `false` when the web server needs no dependencies
([Web server](../configuration/web-server.md#the-base-commit---against)). `GIT_FAILED` means git is
missing, the config is not in a git repository, or the config's directory does not exist at the
base commit.

## "Web server command exited" or "Timed out waiting for …"

The error includes the last lines of the server's output. Check that `webServer.url` is the URL
the server actually listens on (host and port), and raise `webServer.timeout` for slow first
builds. Readiness means a status code of 2xx, 3xx or 400–403.

## A step fails with "strict mode violation"

The selector matches several elements. Make it unique, for example with a `data-testid`:
`[data-testid='menu-toggle']`.

## "No animations detected in this checkpoint"

- The step did not trigger the animation: check the selector and that the interaction really
  causes motion (hover states need `hover`, not `click`).
- The animation ran _before_ the window opened: put a `capture` before the interaction, or check
  the `PRE_TRIGGER_ANIMATIONS` diagnostic.
- GSAP animations need `motionprGsap.register(gsap)` in your app; see
  [GSAP integration](../integrations/gsap.md). Add `adapters: [{ name: "gsap", required: true }]`
  to get an error diagnostic when the adapter is missing.
- Animations driven by `requestAnimationFrame` and inline styles (without WAAPI, CSS or a supported
  engine) are not visible to MotionPR; see [Limitations](limitations.md).
- What a canvas, WebGL or a video shows is recorded with `capture.pixelMotion: true` only
  ([Pixel motion](../features/pixel-motion.md)), and a Lottie through its
  [adapter](../integrations/lottie.md).

## "Animations still running after … ms"

Something is still animating when the timeout expires. Often it's a long or JavaScript-chained
sequence. Raise `capture.waitForAnimationsTimeout`, or the `timeout` of the `waitForAnimations`
step. Infinite animations never block waiting; they are recorded with one iteration sampled.

## Many changes reported as "uncertain"

The elements are matched by DOM position only. Add `data-motionpr-id="…"` (or `data-testid`) to
animated elements. To trust DOM-path matches anyway, set
`comparison.uncertainOnLowConfidence: false`.

## Visual differences on CI but not locally

Fonts and anti-aliasing differ between operating systems. Capture the baseline on the same
platform as CI (see [Baseline management](../ci/baseline-management.md)), raise
`comparison.visual.maxDiffRatio`, add `comparison.visual.ignoreRegions`, or turn the rule off with
`comparison.severity: { visual: "off" }`. Animation timing and easing comparisons are unaffected
by rendering differences.

## Start times differ by a frame

Start times and latency are frame-quantized (about 16.7 ms at 60 Hz) and compared with
`comparison.timing.startToleranceMs` (34 ms by default). Declared durations, delays and easings
are compared exactly.

## Config errors

Validation errors show the file and the exact path, for example `scenarios[0].steps[2].selector`.
TypeScript configs get completion and type errors in your editor through `defineConfig`.

## `motionpr merge`: "… are not shards of one run" (`MERGE_FAILED`)

`merge` (since `0.7.0-alpha`) puts together the captures of one run split with
`--shard`, and the message names what differs between them. Shards captured on different
commits, with a different config, MotionPR version, engine, browser build or platform, or with
different `--scenario` / `--viewport` filters cannot be merged: capture every shard again from
the same commit on the same runner image. `Missing shard 2/4` means a shard job failed before its
capture was uploaded, or its artifact was not downloaded; `is not a shard` means a capture made
without `--shard` was given. See [`motionpr merge`](../cli/merge.md).

## `baseline accept`: "covers part of the scenarios … and cannot be combined" (`CAPTURE_PARTIAL`)

A capture made with `--scenario`, `--viewport` or `--shard` replaces only the baseline scenarios it
selected; the others stay as approved (since `0.7.0-alpha`). That is only done when
both captures come from the same config, MotionPR version, engine, browser build and platform, or
the baseline would hold scenarios that cannot be compared with one another. Capture every
scenario (or merge the shards of a run) and accept that capture. A `capture.concurrency` that
depends on the environment (`ci ? 2 : 1`) changes the config hash; pass `--workers` instead.

## The reduced-motion audit names motion my styles turn off

The audit reports what the reduced-motion capture recorded: the page did not turn that motion
off under `prefers-reduced-motion: reduce` in that browser. A finding whose `fullMotion` is
`unchanged` moves exactly as it does with full motion, so the preference changes nothing there.
Check that the media query wraps the animation itself (not only its duration), and that
JavaScript engines read the preference (`matchMedia("(prefers-reduced-motion: reduce)")`, or
Motion's `MotionConfig reducedMotion="user"`, which turns transform and layout animations off and
keeps `opacity` and colours). Motion you have reviewed and keep goes in
`accessibility.ignore.elements` ([Reduced-motion audit](../configuration/accessibility.md)).

## The report shows "Report unavailable"

The HTML file has no data embedded (for example the bare template was copied). Regenerate:

```bash
npx motionpr report --regenerate
```

## Exit codes

| Code      | Meaning                                                                                                          |
| --------- | ---------------------------------------------------------------------------------------------------------------- |
| 0         | Success; comparison within thresholds                                                                            |
| 1         | A configured regression threshold was exceeded (`comparison.failOn`, `budgets.failOn` or `accessibility.failOn`) |
| 2         | Configuration, execution or comparison error (including failed captures in `motionpr capture`)                   |
| 130 / 143 | Interrupted (Ctrl+C / SIGTERM); servers and the browser are shut down first                                      |

## Known capture limitations

- **Motion inside a web component is missing** (since `0.5.0-alpha`): shadow roots
  attached by script (open or closed), declarative open roots and nested roots are observed. A
  declarative closed root (`<template shadowrootmode="closed">`) is invisible to scripts, and so
  to MotionPR ([Shadow DOM](../integrations/shadow-dom.md#which-shadow-roots)). With
  `0.4.0-alpha` or earlier, CSS motion inside any shadow root was not recorded.
- **Every element inside a component is matched by DOM position**: its host has no identity.
  Elements in a shadow root are identified through their host
  (`test-id:plan-pro >> motionpr-id:glow`), so give the host a `data-testid` or
  `data-motionpr-id`.
- **`No element matches … (waited … ms)`** in a `scroll` or `scrollTo` step: no element matched
  the Playwright selector within `capture.actionTimeout`. Steps reach into open shadow roots, not
  closed ones.
- **Uncertain added and removed animations inside components after upgrading** from
  `0.4.0-alpha`: the baseline was captured before MotionPR looked inside shadow roots. Accept a
  new baseline once ([Shadow DOM](../integrations/shadow-dom.md#upgrading-from-040-alpha)).
- **Scroll containers** (since `0.4.0-alpha`): containers inside iframes are not recorded as
  scroll motion. Inside shadow roots they are since `0.5.0-alpha`.
- **`wheel: … is outside the viewport`**: a `wheel` step with `selector` points at an element that
  is not on screen. Add a `scrollIntoView` step for it first; MotionPR does not scroll on its own.
- **`wheel: … is covered by …`**: another element (an overlay, a sticky header) sits over the
  point, and the wheel would scroll that. Pass a `position` inside the element that is free.
- **Checkpoints wait for a container that scrolls by itself** (a ticker moved with
  `scrollLeft`): every scroll container is waited for. Add it to `ignore.selectors`, or set
  `capture.scrollContainers: false`.
- **Scroll is not replayed:** filmstrips of scroll windows show the final scroll position.
- **Engines created before MotionPR's adapters** (GSAP tweens before `register()`, Anime.js
  instances created with the unwrapped functions) need `track()` and may be recorded with less
  detail; Motion animations started before `createMotionInstrumentation()` are not reported to
  it at all (`MOTION_NOTHING_OBSERVED`); see each integration guide.

## Diagnostic codes

Captures and comparisons carry diagnostics; the report lists them per checkpoint, warnings first.

| Code                                                       | Level                             | Meaning                                                                                                                                                                                               |
| ---------------------------------------------------------- | --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ADAPTER_MISSING`                                          | error if `required`, else warning | A configured adapter did not register in the page                                                                                                                                                     |
| `ADAPTER_PROTOCOL_UNSUPPORTED`                             | error                             | An adapter declares an adapter protocol this MotionPR does not support; it was not registered ([Custom adapters](custom-adapters.md#protocol-2))                                                      |
| `ADAPTER_RECORD_INVALID`                                   | warning                           | An adapter reported an entry without the documented types; it was left out (run [`motionpr adapter check`](../cli/adapter.md))                                                                        |
| `ADAPTER_DIAGNOSTICS_INVALID`                              | warning                           | An adapter's `diagnostics()` returned malformed entries; they were left out                                                                                                                           |
| `ANIMATIONS_NOT_SETTLED`                                   | warning                           | Motion was still running when the wait timed out                                                                                                                                                      |
| `PRE_TRIGGER_ANIMATIONS`                                   | info                              | Animations that started before the interaction were excluded                                                                                                                                          |
| `INFINITE_ANIMATIONS`                                      | info                              | Infinite animations were recorded with one iteration sampled                                                                                                                                          |
| `WINDOW_CAPPED`                                            | warning                           | The motion window exceeded `capture.maxWindow`                                                                                                                                                        |
| `IMPLICIT_CAPTURE`                                         | info                              | A scenario without checkpoints got a final capture labelled `final`                                                                                                                                   |
| `LOW_CONFIDENCE_IDENTITY`                                  | info                              | Some animations are identified by DOM position only                                                                                                                                                   |
| `POSSIBLE_DUPLICATE_RECORDS`                               | warning                           | Two engines animate the same property of the same element at once                                                                                                                                     |
| `NETWORK_NOT_IDLE`, `FONTS_NOT_READY`, `IMAGES_NOT_LOADED` | warning                           | The page was not fully ready after navigation                                                                                                                                                         |
| `FONT_LOAD_FAILED`                                         | warning                           | A web font face failed to load                                                                                                                                                                        |
| `PAGE_ERROR`, `REQUEST_FAILED`                             | warning                           | The page threw an uncaught error, or a request failed                                                                                                                                                 |
| `CONSOLE_ERROR`                                            | info                              | The page logged an error to the console                                                                                                                                                               |
| `SCROLL_NOT_SETTLED`, `SCROLL_STALLED`                     | warning                           | A scroller did not come to rest, or Lenis reports scrolling but never moves ([Lenis](../integrations/lenis.md#troubleshooting))                                                                       |
| `SCROLL_NATIVE`, `SCROLL_LOW_FRAME_RATE`                   | info                              | `scrollTo` used native scrolling; few frames were sampled while waiting for scroll                                                                                                                    |
| `PIXELS_NOT_READABLE`                                      | warning                           | A canvas or video could not be read (a picture from another origin, a canvas drawn by a worker in Firefox); it has a record without samples ([Pixel motion](../features/pixel-motion.md#limitations)) |
| `PIXELS_NEVER_REST`                                        | info                              | A picture moved for the whole window; its mean speed is compared, not its path                                                                                                                        |
| `PIXEL_SURFACES_LIMITED`                                   | warning                           | More than six canvases and videos were visible at once; the rest were not recorded                                                                                                                    |
| `LOTTIE_SCRUBBED`                                          | info                              | The page sets a Lottie's frames itself, which has no timing to record ([Lottie](../integrations/lottie.md#limitations))                                                                               |
| `BROWSER_VERSION_DIFFERS`, `PLATFORM_DIFFERS`              | warning                           | Baseline and candidate come from different browsers or platforms                                                                                                                                      |
| `CONFIG_DIFFERS`                                           | info                              | The capture configuration changed between baseline and candidate                                                                                                                                      |
| `PARTIAL_CAPTURE`                                          | info                              | The candidate was filtered (`--scenario`, `--viewport`): baseline scenarios outside the filter were not compared                                                                                      |
| `SAMPLE_COUNT_DIFFERS`                                     | info                              | Different `capture.samples`; path comparisons use endpoints only                                                                                                                                      |
