# Changelog

All notable changes to MotionPR. The public package is `@erenthedeveloper0/motionpr`; the
workspace packages it bundles are versioned with it. Format:
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/). MotionPR is an alpha: until `1.0`, any
prerelease may change the capture format or the API, and every such change is listed here.

## [0.9.0-alpha] — 2027-01-01

The two roadmap features planned for 0.9.0-alpha. `motionpr record <url>` opens a browser window
and writes what you do there as a scenario, with selectors that hold and a checkpoint wherever
motion settles, and turns the stories of a Storybook into scenarios without a config written by
hand (roadmap: a scenario recorder). `capture.pixelMotion` records what moves inside canvases,
WebGL and videos, where no engine reports an animation: how far, in which direction, for how long
and with what easing, compared like scroll motion; and a Lottie adapter records what `lottie-web`
plays with the timing in the file (roadmap: motion without an adapter). One fix: the report's
scroll velocity chart and the reduced-motion audit now show the speeds the comparison measures.
Nothing changes until you use them: pixel motion is off by default, and with it off captures,
comparisons and the config hash are those of 0.8. Capture schema, comparison schema and adapter
protocol stay at 2, with optional additions only; 0.8 captures and baselines read unchanged, and
0.8 reads 0.9 captures.

### Added

- **`motionpr record [url]`** (roadmap: a scenario recorder). Opens the page in a browser window
  and writes the clicks, hovers, typing, keys, wheel turns and navigation you do there as steps.
  After an action that moved something it waits for the motion to settle and adds
  `waitForAnimations` and a `capture` named after the action; an action that moved nothing gets no
  checkpoint. Selectors are tried from `data-motionpr-id` and the test id over role and accessible
  name to `id`, name and label, chained below the nearest unique ancestor when one is not enough,
  and each matched exactly its element when it was written. Motion that begins late, such as a
  toast after a request, gets a `waitFor` on what appeared. Values of password, card number and
  one-time code fields never leave the page: the step reads an environment variable. What has no
  step yet (drags, `<select>`, files, clicks with a modifier key, iframes, other tabs) is reported
  as it happens. The result is printed, or written with `-o` as a module, as JSON or as a whole
  config that is ready to run, and replayed once without a window to check that it works; an
  existing file is only replaced with `--force`. Options: `--id`, `--browser`, `--viewport`,
  `--no-check`, `--no-web-server`, `--json`.
- **Scenarios from a Storybook**: `motionpr record <storybook-url> --storybook` writes one for each
  story in which something moves, `play` functions included; `--story <id>` picks stories,
  `--still` keeps those without motion. The new `waitForStory` step waits until a story has
  rendered and its `play` function has run, and fails when the story is missing or threw. Tested
  with Storybook 11.
- `recordScenario()`, `storybookScenarios()` and `scenariosSource()` in the public API, with their
  types.
- **Pixel motion: `capture.pixelMotion`** (roadmap: motion without an adapter). While a picture
  changes, the agent keeps small greyscale copies of each visible `<canvas>` and `<video>`, and
  MotionPR derives the movement from them by optical flow. A checkpoint gains `pixelMotion`, one
  record per picture with its path in CSS pixels; the copies are not stored. 2D and WebGL canvases,
  canvases drawn by a worker (not in Firefox) and videos, which are timed on their own clock;
  inside shadow roots too. `waitForAnimations` waits for a video that was told to play to start,
  and for a picture to come to rest; one that never does is compared by its mean speed only.
  Nothing is drawn into the page's canvases, and `preserveDrawingBuffer` is not needed. Off by
  default: it costs 0.3 to 5 ms per frame and picture.
- Comparisons of pictures: distance, direction, duration, easing and peak speed, under the severity
  rules `pixel-removed`, `pixel-added`, `pixel-path`, `pixel-duration`, `pixel-curve` and
  `pixel-velocity`, with the tolerances in `comparison.pixels`. Findings are `estimated`, and
  `uncertain` against a capture that did not watch pictures. The report shows each picture as a
  timeline row, with its path, progress and speed in the inspector. New diagnostics:
  `PIXELS_NOT_READABLE`, `PIXELS_NEVER_REST`, `PIXEL_SURFACES_LIMITED`. Types `PixelMotionRecord`,
  `PixelSample`, `PixelComparison` and `PixelMetrics`.
- **Lottie adapter: `@erenthedeveloper0/motionpr/lottie`.** `motionprLottie.register(lottie)`
  observes every animation a `lottie-web` player loads, and `attach(animation)` a single one. One
  record per playback: the length of the file or of the segment that plays, speed, direction,
  repeats, markers, and where it began or was stopped. Replay draws frames without firing
  `enterFrame`, `loopComplete` or `complete`. Nothing is wrapped, and `lottie-web` is not a peer
  dependency. Tested with lottie-web 5.13.0 (`>=5.10.2 <6.0.0`), SVG and canvas, in Chromium,
  Firefox and WebKit; the adapter passes the conformance suite. `motionpr doctor`, `motionpr init`
  and the report know it, and `SUPPORTED_ENGINE_RANGES` has `lottie`.

### Fixed

- **The report's scroll velocity chart showed speeds that never happened.** It divided the distance
  between two samples by the time between them, and two steps of a smooth scroll can reach the page
  a fraction of a millisecond apart: a Lenis wheel scroll in Chromium went up to 237 px/ms over a
  table that says 4.13, and its real curve was a flat line at the bottom. The reduced-motion audit
  divided the same way, so the speed in _still scrolls smoothly … at up to N px/s_ was 10 to 25%
  too high for Lenis, and for native scrolling in WebKit. Both now use the comparison's
  measurement, over at least 12 ms and on Lenis's own clock. Which scrolls are reported does not
  change, nor do comparison results.

### Upgrading

Nothing to change: 0.8 configs, captures and baselines work unchanged, and baselines stay
comparable. To record canvases and videos, set `capture: { pixelMotion: true }` and accept a new
baseline; against the old one, pictures that move are `uncertain` additions. To record Lottie, call
`motionprLottie.register(lottie)` in the app, add `{ name: "lottie", required: true }` to
`adapters`, and accept a new baseline.

### Known limitations

- `motionpr record` has no step for drags, `<select>` options, files, clicks with a modifier key,
  iframes and other tabs, and does not record touch input.
- Pixel motion is an estimate from pictures: one path per canvas or video, nothing smaller than
  about 1/128 of its longer side, and nothing of pictures from another origin. Canvases drawn by a
  worker are not read in Firefox. WebGPU canvases have no browser test.
- Lottie: `lottie-web` only, not dotLottie players. What moves inside a file is compared through the
  filmstrip, not as timing, and frames the page sets itself (`goToAndStop()`) have no timing.
- A transition that starts and ends between two frames is not found. This is not new: on an
  overloaded machine, a 30 ms transition was missed in 9 of 100 WebKit runs.

## [0.8.0-alpha] — 2026-12-07

The two roadmap features planned for 0.8.0-alpha. A Motion adapter (the library formerly Framer
Motion) records `animate()`, `motion` components and layout animations with the springs they
declare, and a comparison of two springs names what changed as a spring: it overshoots more,
settles later or starts with another velocity, instead of an easing curve that moved (roadmap: a
Motion adapter). The reduced-motion audit captures every scenario a second time with
`prefers-reduced-motion: reduce` and names what still moves there that reduced motion should take
away (large translations, zoom, scroll-linked motion, smooth scrolling and loops that play on
their own), with the element, how far and how fast it moves and the WCAG success criterion; it
reports in a section of its own and fails a run only when `accessibility.failOn` says so (roadmap:
a motion accessibility audit). Two fixes: a Web Animation of an element that never joins the
document (a library checking what the browser supports) is no longer recorded as motion, and a
Lenis scroll's peak velocity and easing no longer depend on when a busy page ran Lenis's frames.
Capture schema, comparison schema and adapter protocol stay at 2, with optional additions only;
0.7 captures and baselines read unchanged, 0.7 reads 0.8 captures, and the audit is not part of
the config hash.

### Added

- **Motion adapter: `@erenthedeveloper0/motionpr/motion`** (roadmap: a Motion adapter).
  `createMotionInstrumentation({ version })`, called before Motion's first animation, listens to
  Motion's inspector hook (`globalThis.__MOTION_INSPECT__`) without wrapping Motion or changing
  its options; an inspector already there keeps receiving every record, and `dispose()` gives the
  hook back. Animations on Motion's frame loop are recorded with their declared timing, Motion's
  ease (sampled from Motion's own function) or spring, `repeat` and `repeatType`, one record per
  element of a stagger (sharing a `group`), and layout animations (`name: "layout"`) with their
  start and end boxes. They are replayed through Motion's `sampleTime()` without running
  `onUpdate`, `onComplete` or motion value subscribers, and every value and inline style is
  restored. The Web Animations Motion creates are claimed: recorded once, as `source: "motion"`,
  `driver: "waapi"`, with the spring Motion traced into their `linear()` easing. Values without an
  element are timing-only records. Tested with Motion 15.0.1 (`>=15.0.0 <16.0.0`) in Chromium,
  Firefox and WebKit; with Motion 13.5 to 14, `animate()` records keep their timing, easing and
  spring without samples. Motion is not a peer dependency (the adapter never imports it). The adapter passes the conformance suite.
- **Springs, recorded and compared as springs.** An animation record carries `spring` when its
  animation follows one: the options as declared (`stiffness`, `damping`, `mass`, `bounce`,
  `visualDuration`, `duration`, `velocity`, `restDelta`, `restSpeed`), the numbers the value moved
  between, the physics they resolve to by Motion's formulas, and what the spring does over that
  distance: `dampingRatio`, `overshoot`, `oscillations`, `settleTime` and `initialVelocity`. A
  spring's easing is its curve (`spring(stiffness 300, damping 30)`) with exact samples. Two
  springs are compared on overshoot (with the easing thresholds), settle time (with the duration
  thresholds) and initial velocity, under a new severity rule `spring`:
  _Spring overshoot 22.1% → 47.4% of the distance; swings past it 4× (was 2×) (damping 15 → 8)_,
  _Spring settles 712ms later (793ms → 1505ms)_. A change in the curve none of these explains is
  reported as _Spring curve: …_. The report's track inspector shows the spring's overshoot,
  settle time, damping ratio and initial velocity for both sides.
- `spring` on adapter animations and claims (`AdapterSpring`), an optional addition to adapter
  protocol 2: custom adapters of spring engines get the same records and comparison. A malformed
  spring is ignored, and `motionpr adapter check` names it.
- `motion` in `motionpr doctor` (installed version, tested range, registration in the page),
  `motionpr init` (detected from `package.json`, with its setup line in the config) and the
  report (engine label and filter, `Motion · WAAPI` and `Motion · layout` kinds);
  `SUPPORTED_ENGINE_RANGES.motion`; the types `SpringRecord` and `AdapterSpring` in the public
  API.
- **Reduced-motion audit** (roadmap: a motion accessibility audit). With `--accessibility` on
  `capture` and `run`, or `accessibility: { enabled: true }` in the config, each engine captures
  the scenarios a second time with `prefers-reduced-motion: reduce` (without filmstrips or
  checkpoint screenshots, in a temporary directory, with a checkpoint added at page load) and checks what still moves there.
  Five rules: `large-translation` (an element still travels further than `maxDistance`, 48 px),
  `zoom` (its scale still changes by more than `maxScaleChange`, 20%), `scroll-linked` (parallax
  and other scroll-driven motion still moves), `smooth-scroll` (the page or a container still
  scrolls smoothly instead of jumping) and `autoplay-loop` (motion that started on its own repeats
  forever or plays longer than `maxLoopDuration`, five seconds). Each finding names the element
  (key, selector, label), how far it moves and how fast (peak px/s), the WCAG success criterion
  (2.3.3 Animation from Interactions; 2.2.2 Pause, Stop, Hide for loops), and whether the same
  motion is unchanged, changed or absent with full motion. Findings are `warning` by default;
  `severity` grades or turns off each rule, `ignore` leaves scenarios and elements out, and
  `failOn` (default `never`) decides when they fail the run. A config that already captures
  reduced motion is audited from its own capture, without a second one.
- The audit is stored in `capture.json` as `accessibility`, printed after the capture
  (`Reduced motion  PASSED | FINDINGS | FAILED`), shown in the report (a top-bar badge and a
  _Reduced motion_ section in the checkpoint and track inspectors, with the WCAG criterion), added
  to `$GITHUB_STEP_SUMMARY`, `summary.md` and the report's Markdown export, and given in `--json`
  as `accessibility`. A finding at or above `accessibility.failOn` makes `capture` and `run` exit
  `1`, also without a baseline and when the comparison passes. `motionpr merge` adds up the audits
  of shards, and `report --regenerate` shows the audit a capture holds. `--no-accessibility` skips
  it for one run.
- `auditReducedMotion()`, `ACCESSIBILITY_RULES`, `ACCESSIBILITY_WCAG` and the types
  `AccessibilityConfig`, `AccessibilityRule`, `AccessibilityResult`, `AccessibilityFinding` and
  `AccessibilitySeverity` in the public API; `accessibility` and `onAccessibilityPass` in
  `CaptureProjectOptions` (`captureProject()`).

### Fixed

- **A library's support check was recorded as motion.** A Web Animation of an element that never
  joined the document (Motion animates a detached element once to find out whether the browser
  supports `linear()` easing) was recorded as an animation of its own, matched by DOM position,
  and could appear as _Added_ or _Removed_ between runs. Animations whose element was detached when
  they started and still is when the checkpoint is collected are now left out; an element
  animated first and attached right after is recorded as before.
- **Two captures of one Lenis scroll could differ in peak velocity by half, or in easing.** Lenis
  computes each position for its frame's time, and a page that is busy as a scroll begins runs
  Lenis's frames late and then catches up: a step can reach the page a fraction of a millisecond
  after the previous one, or bring two frames' movement in one. The movement was timed on the
  page's clock, so on a loaded machine the `astro-lenis` example compared with itself as _Peak
  scroll velocity 10.78 → 5.37 px/ms (-50%)_, a warning (the 0.8.0-alpha release check;
  0.7.0-alpha measures the same way), and against a capture whose frames ran on time its easing
  read as changed by 12% at 4% of the movement. The Lenis adapter now records Lenis's own clock
  with every sample (`engineTime`, optional in the capture schema and the adapter protocol), and a
  scroll's velocities and easing curve are timed on it when it advances with every new position;
  otherwise, and for captures from before 0.8.0-alpha, on the window clock as before. The settle
  time still counts on the window clock, from the interaction.

### Upgrading

Nothing to change: 0.7 configs, captures and baselines work unchanged, and baselines stay
comparable. To record Motion, add `createMotionInstrumentation({ version })` to the app and
`{ name: "motion", required: true }` to `adapters`, then approve a new baseline: the Web Animations
Motion creates, recorded as native before, are now Motion's records, and its frame-loop animations
are recorded for the first time. To audit reduced motion, set
`accessibility: { enabled: true }` or pass `--accessibility`; it reports without failing until
`accessibility.failOn` is set.

### Known limitations

- Motion: layout animations whose edges run on springs of their own (interrupted with velocity)
  are timing and spring only; values without an element are timing only; `animate()` sequences
  have no timeline record; `scroll()`, `useScroll`, `AnimatePresence`, drag and gestures are not
  covered by tests yet, nor the `framer-motion` package.
- The reduced-motion audit captures every scenario a second time, in real time (on the demo app
  in Chromium, 14.5 s on top of the capture's 25 s). It finds motion; it does not decide whether a page conforms to WCAG (essential
  motion and pause controls are not looked for). Canvas, WebGL and video are not audited, and a
  loop started between two checkpoints is in neither window. `motionpr compare` does not audit.

## [0.7.0-alpha] — 2026-12-05

Four roadmap features, planned across 0.7.0-alpha to 0.10.0-alpha, ship together.
`motionpr run --against main` builds, serves and captures the base commit in a temporary git
worktree and compares the current checkout with it on the same machine, so a pull request needs no
committed baseline (roadmap: base-branch comparison as a run mode). Motion budgets check every
capture, with or without a baseline, against the rules a design system sets: how long motion runs,
how many elements move at once, the durations and easings allowed, and layout properties animated
where `transform` would do (roadmap: motion budgets). `--shard` splits a run over CI jobs and
`motionpr merge` puts the shards back together, while `--workers` and `--parallel` capture scenarios
and engines at the same time (roadmap: parallel and sharded runs). Each comparison report comes with
an animated PNG of every changed checkpoint, baseline and current side by side on one clock, in a
`summary.md` whose links open the report at the moment the two sides differ most (roadmap: animated
previews for pull requests). Four fixes: a run filtered with `--scenario` or `--viewport` no longer
reports every scenario it left out as removed, `baseline accept` of such a capture keeps the rest of
the baseline, progress with `capture.concurrency` above 1 no longer mixes scenario runs up, and an
animation still waiting for its first frame when a scenario's first step begins is no longer counted
as caused by it.
Capture schema, comparison schema and adapter protocol are unchanged, 0.6 captures and baselines
read unchanged, and neither budgets nor previews are part of the config hash.

### Added

- **Runs against a branch: `motionpr run --against <ref>`** (roadmap: base-branch comparison as a
  run mode). The ref (a branch, tag, commit or `HEAD~1`) is checked out into a temporary git
  worktree outside the repository, its dependencies are installed there with the frozen install
  of its lockfile, the configured web servers build and serve it from there, and every selected
  engine captures it; then the current checkout is served and captured the same way, and each
  engine's two captures are compared and reported. A pull request needs no committed baseline and
  no capture from a matching platform. Both sides use the current checkout's config; the
  committed baseline is not read or changed, and the base capture is kept in
  `.motionpr/tmp/base/<browser>/`. The report, `$GITHUB_STEP_SUMMARY` and `--json`
  (`against: { ref, commit }`) name the commit; the worktree is removed on every path, Ctrl+C
  included. Refused with exit `2` before anything is captured: an unknown ref (with the fetch to
  run in a shallow clone), a ref that starts with `-`, a config without `webServer`,
  `--no-web-server`, and a `webServer.url` that something already serves.
- `against.install` in the config: `"auto"` (default: `npm ci`, `pnpm install --frozen-lockfile`,
  `yarn install --immutable` or `--frozen-lockfile`, `bun install --frozen-lockfile`, from the
  nearest lockfile up to the repository root, or nothing without one), a shell command, or
  `false`.
- Error codes `GIT_FAILED`, `GIT_REF_NOT_FOUND` and `INSTALL_FAILED`; `CaptureOptions.git` records
  another checkout's commit in a capture.
- **Motion budgets** (roadmap: motion budgets): rules in a new top-level `budgets` section that
  every capture is checked against, with or without a baseline. `maxDuration` caps how long a
  checkpoint's motion runs after its trigger; `maxConcurrent` caps the elements in motion at the
  same moment; `durations` and `easings` list the durations (ms) and CSS easing curves a design
  system allows, as lists or named tokens, with curves compared by shape (GSAP and Anime.js eases
  through their samples); `layoutProperties: true` reports animations of `width`, `height`,
  `top`, `margin` and the other layout properties. `overrides` set other ceilings for some
  scenarios or checkpoints, `ignore` leaves scenarios and elements out, `severity` grades or turns
  off each rule (`max-duration`, `max-concurrent`, `duration`, `easing`, `layout-property`), and
  `failOn` (default `warning`) decides when they fail. `capture`, `run` and
  `report --regenerate` check them: findings are printed, listed in the report (top bar,
  checkpoint and track inspector, with links to the animation and the moment), added to
  `$GITHUB_STEP_SUMMARY`, and given in `--json` as `budgets`; an over-budget capture makes
  `capture` and `run` exit `1`, also without a baseline and when the comparison passes. Without
  `budgets`, nothing changes. Budgets are not part of the config hash.
- `checkBudgets()`, `BUDGET_RULES` and the types `BudgetsConfig`, `BudgetRule`, `BudgetResult`,
  `BudgetFinding` and `BudgetSeverity` in the public API; `budgets` in `WriteReportOptions`,
  `GenerateReportOptions` and `ReportData`.
- Optional `selection` in captures made with `--scenario` or `--viewport` (the filters as given).
  Capture schema unchanged at 2; older captures read as complete.
- **Sharded runs: `--shard <index>/<total>` and `motionpr merge`** (roadmap: parallel and sharded
  runs). `capture` and `run` capture one part of the scenario runs (contiguous blocks in config
  order, the first shards taking one more when they do not divide evenly); the capture records
  the runs it made as `selection.shard` (`{ index, total, keys }`), and `run --shard` compares it
  with that part of the baseline. `motionpr merge <captures...>` checks that captures are the
  shards of one run (same commit, config, MotionPR version, engine, browser build, platform,
  settings and filters; none missing or given twice) and writes the capture a serial run would
  have made, as the engine's latest capture or to `-o <dir>`. The CI guide has a matrix recipe.
- **`--workers <n>`** on `capture` and `run`: scenario runs captured at the same time (1–16),
  overriding `capture.concurrency` for one run without changing the config hash.
- **`--parallel`** on `capture` and `run`: with several engines, capture with all of them at the
  same time against one web server; each engine's output is held and printed whole, in engine
  order, and the exit codes combine as in a serial run.
- `baseline accept` of a capture made with `--scenario`, `--viewport` or `--shard` updates the
  scenarios it selected and keeps the others (`Updates`, then replaced, added, removed and kept
  in the output; `partial` in `--json`).
- Error codes `MERGE_FAILED` and `CAPTURE_PARTIAL`; `shard` and `workers` options in
  `CaptureProjectOptions` (`captureProject()`) and `CaptureOptions` (`runCapture()`).
- **Animated previews for pull requests** (roadmap: animated previews for pull requests). A
  comparison report (`run`, `compare`, `report --regenerate`) comes with an animated PNG of each
  changed checkpoint in `previews/`: the baseline and the current capture side by side on one
  clock, in real time, cropped to where elements move, most severe first. Next to them,
  `summary.md` holds the Markdown summary `run` writes to `$GITHUB_STEP_SUMMARY` and the
  previews, each linked to the report at its checkpoint and the moment the two sides differ most.
  The step summary says where the previews are, the terminal prints how many were written, and
  `--json` gives `summaryFile` and `previews`. A new `previews` config section (`enabled`, `max`,
  `size`, `crop`) controls them; it is not part of the config hash. No new dependency: frames are
  read and the APNG is written with pngjs and Node's zlib.
- **Report links**: `index.html#scenario=<key>&checkpoint=<label>&t=<ms>` opens a report at a
  scenario, a checkpoint and a time. The address follows what is shown (the time while paused),
  and a fragment edited by hand is followed.
- `previews` and `summary` in `WriteReportOptions` and `GenerateReportOptions`; `previews`,
  `skippedPreviews` and `summaryPath` in `GeneratedReport`; the types `PreviewsConfig`,
  `ReportPreview`, `SkippedPreview` and `PreviewSkipReason`.

### Changed

- **Comparison reports take longer and hold more.** `run`, `compare` and `report --regenerate`
  write the animated previews and `summary.md` next to the report by default: about 0.4 s per
  changed checkpoint on an Apple M5, up to `previews.max` (10), and nothing for a run without
  changes. `previews: { enabled: false }` turns them off.

### Fixed

- **A filtered run compared every other scenario as removed.** `run -s menu` against a complete
  baseline reported each scenario it did not run as a critical _Scenario removed_ and exited `1`,
  although the documentation suggests exactly that command; `--viewport` did the same. A
  filtered capture now records its filters, and is compared with the baseline scenarios they
  select (info diagnostic `PARTIAL_CAPTURE` with the number left out); a selected scenario that
  was not captured is still removed.
- **`baseline accept` of a filtered capture dropped every other scenario from the baseline.**
  Accepting the capture of `capture -s menu` replaced the whole baseline with it, so the next
  complete run reported every other scenario as added. The capture's scenarios now replace their
  own and the others are kept; captures that cannot be combined are refused (`CAPTURE_PARTIAL`).
- **Progress with `capture.concurrency` above 1 mixed scenario runs up**: counts of checkpoints
  and animations were shared between runs captured at the same time, and each run's line could
  carry another's numbers. Each run now keeps its own.
- **An animation already on the page could count as caused by the first step.** One still waiting
  for its first frame when a scenario's first interaction began (a page that had not drawn yet,
  e.g. a load-time spinner) got its start time after the interaction and stayed in the
  checkpoint. An infinite one also became the window's origin and stretched the window to one
  iteration, so the comparison showed it _Added_ or _Removed_ (critical) in one run and not the
  next. Animations running or waiting to start when the first interaction begins now belong to the
  state before it (info `PRE_TRIGGER_ANIMATIONS`); one the page plays again is still recorded.

### Upgrading

Nothing to change: 0.6 configs, captures and baselines work unchanged, and baselines stay
comparable. To skip the animated previews, set `previews: { enabled: false }`. A baseline that was
approved from a `--scenario` or `--viewport` capture before this version holds only those scenarios
(the others were dropped): approve a complete capture once to bring them back.

### Known limitations

- `run --against` builds the base commit from what git tracks (untracked files such as `.env` and
  submodules are not in its worktree) with the current config's `webServer` command, installs its
  dependencies on every run, and needs the base branch in the clone (`fetch-depth: 0` in GitHub
  Actions). The two sides are served one after the other on one URL.
- Budgets check animations, not scroll motion, and not the durations and easings of loops and
  scroll-linked animations; `motionpr compare` does not check them.
- `--shard` splits the scenario runs in config order, not by how long they take, and a shard
  reports no removed scenarios: only a comparison of the merged run does.
- `--workers` above `1` and `--parallel` share one machine: start times and latency, which are
  observed live, get noisier on a loaded machine.
- Previews are made from PNG filmstrips (checkpoints with JPEG frames, `frames: false` or only
  scroll motion get none), at the capture's frame rate and in real time. `$GITHUB_STEP_SUMMARY`
  cannot show images and MotionPR posts no comments: the previews are in the report artifact.

## [0.6.0-alpha] — 2026-12-04

Three example projects show MotionPR set up the way a project uses it, each with scenarios, a
baseline captured in CI and a change to try: plain HTML, React with GSAP, and Astro with Lenis
(roadmap: example projects). A workflow runs them against their baselines with the MotionPR built
from the same commit, and the integration tests run them in Chromium, Firefox and WebKit. Writing
them turned up two capture bugs, both fixed: a timeline that played before the interaction stayed
in the checkpoint as an empty record, and a GSAP timeline emptied by `revert()` was reported.
Three more fixes keep two runs of one build agreeing when frames come late, as on a busy CI
machine, and across Lenis 1.3.28's finer snap to the target: a scroll whose first frames were
missed read as a new easing, the first animation a click started could be left out as older than
the click, and a scroll's last sub-pixel steps counted as settling. Capture schema, comparison
schema and adapter protocol are unchanged, and 0.5 captures read unchanged; a 0.5 baseline that
holds one of those timelines reports it once as removed (a warning) until the baseline is
approved again.

### Added

- **Example projects** in [`examples/`](examples/), each a standalone npm project on the
  published package:
  - [plain-html](examples/plain-html/): one page and a dependency-free static server; CSS
    transitions (a menu panel that opens and closes, a hover), CSS animations with a stagger and
    Web Animations (checklist rows), with no adapter.
  - [react-gsap](examples/react-gsap/): React 19 with `useGSAP` and Vite, captured from the
    production build; a named timeline with labels, a staggered reveal and a drawer, through the
    GSAP adapter.
  - [astro-lenis](examples/astro-lenis/): Astro 7 with Lenis; an anchor link and a mouse-wheel
    scroll that settle before the checkpoint, and scroll-revealed transitions, through the Lenis
    adapter.

  Each README walks through approving a local baseline, the change to try and what MotionPR
  reports for it.
- **The Examples workflow** (`.github/workflows/examples.yml`): for each example,
  `motionpr install --with-deps` and `motionpr run --ci` against the committed baseline, as a
  project's own workflow runs, with the capture and the report uploaded as artifacts. Read-only
  token, SHA-pinned actions, nothing published. The committed baselines are captures from it.
- `pnpm examples:accept <dir>` approves the examples' baselines from the workflow's artifacts and
  refuses captures that were not made on Linux in CI by the checkout's MotionPR version;
  `pnpm version:set` keeps the examples' `^version` range on the release.
- Integration tests that run each example in Chromium, Firefox and WebKit (two runs of one build
  agree; the change each README suggests is found), and unit tests that keep the examples
  standalone, their configs valid, their READMEs accurate and every example in the workflow.
- A documentation page, [Example projects](docs/getting-started/examples.md).

### Changed

- The Lenis adapter is verified with Lenis 1.3.30 (supported range `>=1.1 <2`, unchanged); the
  demo app and the Astro + Lenis example use it.

### Fixed

- **A timeline that played before the interaction stayed in the checkpoint.** Animations that
  start before a checkpoint's first interaction belong to the previous state and are left out
  (`PRE_TRIGGER_ANIMATIONS`), but the GSAP or Anime.js timeline they played in was kept, without
  children: a load-time intro appeared, empty, in every later checkpoint of the scenario. Such a
  timeline is now left out too, unless an animation of it remains in the checkpoint.
- **GSAP: a timeline emptied by `revert()` was reported** as a 0 ms timeline. `useGSAP` reverts its
  context when React unmounts a component, and React's StrictMode mounts every component twice in
  development, so each timeline appeared twice, once empty, with names numbered `#2`. A timeline
  with nothing to play is no longer reported, like a zero-duration tween.
- **The same scroll's easing differed between runs when frames were missed as it began.** An
  engine's first step covers however long the page took to draw its next frame: when a busy page
  missed a frame just as a Lenis scroll began, the first new position came that much further
  along (in headless WebKit at 30 frames a second, 33% of the distance instead of 18%), and two
  runs of one build read as _Scroll easing changed: progress deviates up to 13% of the distance at
  3% of the movement_, a warning, in CI. Nothing is observed before a scroll's first new position,
  so easing curves are now compared from the first progress both captures observed, each over the
  rest of its movement; a different easing still differs there. The curve also begins a frame
  before the first new position rather than at the window origin, which an interaction or another
  animation can place earlier; the settle time still counts from the origin, so a scroll that
  begins later still takes longer.
- **The first animation a click started could be left out.** Engines date a new animation to the
  last frame they drew, which can be before the interaction that started it, and animations that
  began more than 17 ms before the interaction were left out as part of the previous state.
  When frames ran late, the first tween of the React + GSAP example's stagger was dated 19 ms
  before the click in Firefox in CI, so two runs of one build read as _Removed: gsap
  “work-reveal” on work-1_ (critical), with the stagger's other starts 80 ms earlier. An
  animation now counts as earlier only when it began more than 17 ms before the last frame drawn
  before the interaction.
- **A scroll settled at its last sub-pixel step.** Lenis 1.3.28 snaps to its target within 0.05 px
  instead of half a pixel, so the same scroll moved on for about 23 frames by fractions of a pixel
  and read as _Scroll takes 1299ms → 1683ms to settle (+384ms)_ and as a changed easing, both
  warnings, after a patch update of Lenis. A scroll has now settled once it stays within half a
  pixel of where it stopped.

## [0.5.0-alpha] — 2026-11-22

Motion inside shadow roots is recorded, identified through each component's host and compared
like the rest of the page, in open, closed, nested and declarative roots (roadmap: Shadow DOM).
`scroll` and `scrollTo` steps now find their elements with Playwright, like every other step, so
their selectors reach into shadow roots too. The adapter contract is frozen as adapter protocol 2,
with a conformance suite that custom adapters can run (`motionpr adapter check`), and what
adapters report is checked before it is written, so one malformed entry no longer makes a capture
unreadable (roadmap: adapter protocol 2). Capture schema and comparison schema stay at version 2:
the new fields are optional or have defaults, so 0.4 captures read unchanged, and custom adapters
written for 0.4 or earlier keep working as protocol 1 adapters.

### Added

- **Shadow roots.** The agent wraps `attachShadow` before page scripts run (open and closed
  roots), finds declarative open roots (`<template shadowrootmode="open">`) once the document is
  parsed, when a window opens and before each interaction, and asks each root directly for what
  does not leave it: its animations (`document.getAnimations()` leaves shadow trees out) and its
  `scroll`, `transitionrun`, `transitionstart` and `animationstart` events. CSS transitions, CSS
  animations and Web Animations inside components are recorded, waited for before checkpoints,
  frozen and replayed deterministically, and their non-lazy images are waited for after
  navigation.
- **Identity through the host.** An element inside a shadow root is identified within that root
  (an `id` or a label only has to be unique there; a path starts at the nearest identified
  ancestor in the root or at its top, `#shadow-root`) and prefixed with its host's identity:
  `test-id:plan-pro >> motionpr-id:glow`, selector
  `[data-testid="plan-pro"] >> [data-motionpr-id="glow"]` (Playwright's chaining operator;
  `:scope` stands for the host). It is as reliable as the less reliable of the two. Records carry
  the host's key as `element.shadowHost`. An element that a component re-renders while it
  animates is found again through its selector and replayed.
- **Scroll containers inside shadow roots** are recorded like any other
  (`native:test-id:inbox >> test-id:list:vertical`), whether a `scrollTo` or `wheel` step or the
  page scrolls them.
- **Staggers across components.** The same element of numbered components
  (`test-id:plan-1 >> …`, `test-id:plan-2 >> …`) is one stagger family:
  _Stagger interval 60ms → 120ms across 3 elements_.
- Findings name the hosts, then the element:
  _css-transition “opacity” on plan-pro >> glow: Duration 300ms → 450ms (+150ms, +50%)_.
- `settings.shadowRoots` in captures (`false` when read from older ones) and the optional
  `ElementIdentity.shadowHost`.
- A documentation page, [Shadow DOM and Web Components](docs/integrations/shadow-dom.md).
- Browser tests in Chromium, Firefox and WebKit (open, closed, nested and declarative roots,
  selectors Playwright resolves, a replaced element, an image added after load,
  `ignore.selectors` on a host, containers
  under `scrollTo`, `wheel` and the page, step selectors, two runs of one build, a changed
  duration and stagger, an old baseline), a GSAP and an Anime.js test with targets inside shadow
  roots, and unit tests for the comparison, the schema and selector parsing.
- **Adapter protocol 2.** `PROTOCOL_VERSION` is `2` and frozen until `1.0`: it changes only by
  optional additions whose absence keeps today's behaviour, and a change that would break a
  protocol 2 adapter gets a new number while the agent keeps accepting 2. Adapters declare it with
  `protocol: 2` (the GSAP, Anime.js and Lenis adapters do). The agent accepts protocols 1 and 2
  (`SUPPORTED_PROTOCOLS`); an adapter that declares another is not registered, and the scenario
  gets an `ADAPTER_PROTOCOL_UNSUPPORTED` error (instead of `ADAPTER_MISSING`) with a `failed` row
  in the adapter table.
- **`motionpr adapter check <page>`**, the adapter conformance suite. It loads a page that uses
  the adapter in Chromium, Firefox or WebKit (`--browser all`) and runs 21 checks: registration,
  protocol, metadata and capabilities; every entry `collect()` and `collectTimelines()` return;
  `collect()` without side effects; `isAnimating()` against the entries' own timing; `seek()` at
  0 %, 50 % and 100 % of each animation, twice; values held across frames during replay;
  `endReplay()` against a snapshot; no engine callbacks during replay (pages report them to
  `window.__MOTIONPR_CHECK__`); `seekProgress()`; `beginWindow()`; `scrollTo()` and
  `collectScroll()`; `claims()` against a foreign Web Animation; `diagnostics()`; the page without
  MotionPR; and a real capture, which must validate without adapter diagnostics. A local HTML file
  is served from its folder. Exit `1` when a check fails, `--json` for the report. The same suite
  is `checkAdapter()` in the API, with `ADAPTER_CHECKS` (stable check ids) and the
  `AdapterCheckOptions`, `AdapterCheckReport`, `AdapterCheckResult`, `AdapterCheckStatus`,
  `AdapterCheckSubject` and `AdapterCheckId` types.
- `adapters[].protocol` in captures (the protocol each adapter declared), and `motionpr doctor`
  shows it for every registered adapter and fails an adapter the agent refused.
- `PROTOCOL_VERSION`, `SUPPORTED_PROTOCOLS`, `AdapterClaim` and `ScrollState` are exported for
  typed custom adapters.
- [Custom adapters](docs/advanced/custom-adapters.md) is now the protocol 2 reference (members,
  capabilities, entry fields, rules, checking an adapter), with a new page for
  [`motionpr adapter`](docs/cli/adapter.md).
- Browser tests in Chromium, Firefox and WebKit: the agent with protocol 1, 2 and 3 adapters and
  invalid entries; the suite against a small engine whose `?bug=` switches each break one rule
  (every one fails the check that names it, and nothing else); the GSAP, Anime.js and Lenis
  adapters pass it; the CLI command's exit codes and JSON. Unit tests for every contract rule.

### Changed

- **`scroll` and `scrollTo` steps find their elements with Playwright**, like `click` and `hover`:
  their selectors reach into open shadow roots and may use Playwright's engines (`text=…`,
  `role=…`, `>>`). They take the first match, as before, and wait up to `capture.actionTimeout`
  for it to be attached instead of failing at once:
  _No element matches [data-testid=missing] (waited 10000 ms)._ The elements are found before
  the step's trigger time, so latency is measured as before.
- `ignore.selectors` also match the hosts of the shadow roots an element is in, and their
  ancestors: ignoring a component's host ignores everything inside it, also while MotionPR waits
  for motion to settle.
- Against a capture made before MotionPR looked inside shadow roots (`settings.shadowRoots`
  `false`), records inside shadow roots are first paired with its records by their key within
  the root, as fuzzy matches whose changes are all `uncertain` (that capture also replayed them
  without freezing the rest of the component). Animations and scroll containers it could not
  see, and its records that may be those under their old key, are `uncertain` instead of a
  `warning` (`animation-added`, `scroll-added`) or `critical` (`animation-removed`,
  `scroll-removed`): _… The baseline was captured before MotionPR looked inside shadow roots
  (MotionPR 0.4.0-alpha or earlier), so this is uncertain; capture it again to compare this
  animation._ A severity set for the rule still applies. A ScrollTrigger scroller inside a shadow
  root counts as the same scroller when only its host is missing from the old key.
- **What adapters report is checked.** An animation, timeline or scroll track whose fields do not
  have the documented types is left out of the capture with an `ADAPTER_RECORD_INVALID` warning
  that names the field (and points to `motionpr adapter check`); the adapter's other entries are
  kept. An entry whose id was already reported in the same `collect()` is left out too. Missing
  nullable fields (`name`, `target`, `startTime`, `duration`, a timeline's `name`, `startTime`
  and `progress`, a scroll track's `wrapper`) read as `null`. Malformed `diagnostics()` entries
  are left out with `ADAPTER_DIAGNOSTICS_INVALID`, and a `version`, `supportedRange` or
  capability that is not a string is ignored.
- The agent's `protocol` is `2`.

### Fixed

- CSS transitions and CSS animations inside shadow roots were not recorded, and checkpoints did
  not wait for them: `document.getAnimations()` leaves shadow trees out, and `transitionrun` and
  `animationstart` do not leave the root. The documentation said they were discovered.
- Web Animations inside shadow roots were recorded without their host: the instances of a
  component shared one key (told apart by `#2`, `#3` in start order), a path from the top of a
  root read as `path:body>…`, and their selectors did not find the element, so one that was
  re-rendered was not replayed. While MotionPR replayed a window, other animations inside shadow
  roots kept running.
- `scroll` and `scrollTo` steps could not reach elements inside shadow roots, and failed on the
  Playwright selector syntax that the documentation allowed for every step (`text=…`).
- One malformed entry from a custom adapter (a `duration` given as a string, an unknown
  `direction`, a missing `name`, a `meta` value that is an object) was written into the capture,
  and the whole capture then failed validation: `compare`, `run` and `baseline accept` refused
  it. A malformed diagnostic or a non-string engine version did the same.

### Upgrading

Baselines accepted with `0.4.0-alpha` or earlier did not look inside shadow roots. In checkpoints
with motion inside web components, comparisons against them report `uncertain` added and removed
records, and `uncertain` changes on the records paired by key, until a new baseline is accepted
(`npx motionpr baseline accept`). Keys of elements outside shadow roots are unchanged, and
nothing changes for pages without shadow roots. A `scroll` or `scrollTo` step whose selector
matches nothing now fails after `capture.actionTimeout` (10 s by default) instead of at once.

Custom adapters need no change: without `protocol` they are protocol 1 adapters, which have the
same members. Run `npx motionpr adapter check <page>` and declare `protocol: 2` once it passes.
Entries that used to make a capture unreadable are now left out with an `ADAPTER_RECORD_INVALID`
warning instead.

### Known limitations

- Declarative closed shadow roots, the browser's own shadow trees (form controls, media) and
  iframes are not observed.
- Steps and screenshot masks do not reach into closed shadow roots (Playwright does not pierce
  them): an input inside a closed root is not masked; mask its host instead.
- Elements slotted into a component are identified in the page's DOM, not through the host.
- While capturing, the agent polls every shadow root once per frame: 1,000 roots took 0.3 ms per
  frame in Firefox, 0.6 ms in Chromium and 1 ms in WebKit.
- Scroll tracks from custom adapters are recorded as `native` scroll motion (the capture format
  knows Lenis and native scrolling).
- The conformance suite has no steps: the page must start the engine's animations when it loads.
  Replay callbacks are checked only when the page reports them, and one adapter is checked per run.

## [0.4.0-alpha] — 2026-11-20

Where a GSAP ScrollTrigger animation runs in the scroll is compared from the `start` and `end`
positions ScrollTrigger resolved, so two runs of one build agree in every engine, also under
native smooth scrolling (roadmap: stable ScrollTrigger positions under native smooth scrolling).
The scroll motion of native scroll containers is recorded, compared and waited for like the
document's, and `wheel` steps can point at an element (roadmap: nested native scroll
containers). Capture schema and comparison schema stay at version 2, and the adapter protocol at
1: the new fields are optional or have defaults, so 0.3 captures and custom adapters work
unchanged.

### Added

- **ScrollTrigger positions.** Records of ScrollTrigger animations carry `scrollLink`, read from
  the ScrollTrigger instance's public, read-only state: the `start` and `end` scroll positions it
  resolved (px), its scroller (`null` for the document, otherwise the container's element key)
  and axis, `scrub` (`0` for `scrub: true`, the smoothing in ms for `scrub: <seconds>`, `null`
  without scrub) and, without scrub, its four `toggleActions`. Nothing is refreshed or replayed.
- **Comparison by resolved positions.** A moved `start` or `end` is reported once per animation:
  _Starts at scroll position 400px → 550px (+150px)_ (`scroll-start`/`scroll-end`, graded by the
  `scroll-position` rule with `comparison.scroll.positionTolerancePx` and `warnPositionPx`). A
  changed `scrub` or `toggleActions` is a scroll setting (`scroll-config`, `scroll-curve` rule):
  _Scroll setting scrub: on → 500ms_ (`info`; a `warning` when scrubbing is turned on or off).
  Positions on another scroller or axis are not compared: _Scroll-linked to document →
  test-id:panel_ (`warning`).
- Adapter protocol: optional `AdapterAnimation.scrollLink` for custom adapters with
  scroll-linked animations; `AnimationRecord.scrollLink` in captures. Public types
  `AdapterScrollLink` and `ScrollLink`.
- Browser tests in Chromium, Firefox and WebKit (recorded positions, two runs of one build with no
  finding at all, a moved start, `scrub` and `toggleActions` changes, a ScrollTrigger in a scroll
  container) and unit tests for the comparison and the schema.
- **Scroll containers.** Overflow elements that scroll get a `ScrollMotionRecord` each
  (`native:test-id:feed:vertical`, `sessionId: "container"`, the container as `wrapper`, its
  `scrollBehavior` and `scrollSnapType` as options), whether a step scrolls them (`scrollTo` with
  `selector`, `wheel`) or the page does (a carousel's "next" button, a chat log scrolling to its
  newest message). Before each interaction and when a window opens, the agent notes where every
  container rests (about 1 ms per 1,000 elements), so records start from rest; movement comes
  from the containers' scroll events, with no per-frame layout reads. A container that a scroll
  engine already records (a Lenis `wrapper`) is not recorded twice, and containers matched by
  `ignore.selectors` are skipped. Instant `scroll` steps stay state changes.
- **Settling waits for containers.** `waitForScrollSettled` and the settle before a checkpoint
  wait for every container that moved in the window or that a `scrollTo` step is scrolling.
- **`wheel` over an element.** `selector` puts the pointer at the centre of the element's visible
  part first (`position` is then relative to its top-left corner), so the wheel scrolls that
  container, or the Lenis instance whose `wrapper` it is. The step fails with a message when the
  element is outside the viewport (_wheel: … is outside the viewport at (116, 1000). Bring it
  into view first, e.g. with a scrollIntoView step._) or covered by another element.
- `capture.scrollContainers` (default `true`; `false` records the document scroller only) and
  `settings.scrollContainers` in captures, which reads as `false` for older captures.
- Browser tests in Chromium, Firefox and WebKit (a `scrollTo` and a `wheel` step in a container,
  page-driven motion, a container that begins to overflow during the window, two containers in
  one scenario, instant positioning, `ignore.selectors`, the opt-out, refused `wheel` points, two
  runs of one build, a changed destination and snapping, a baseline without containers), a Lenis
  test with a `wrapper`, and unit tests for the comparison and the schema.

### Changed

- When both captures have resolved positions, a ScrollTrigger animation's progress at the same
  scroll position is no longer compared. That comparison relates two live recordings (progress
  and scroll position), and under native smooth scrolling two runs of one build differed by up to
  11% in Firefox and 28% in WebKit. It stays the fallback when either capture has no positions.
- The demo app's moved journal parallax is reported as _Starts at scroll position 4028px →
  4268px (+240px)_, the same in all three engines, instead of as a progress difference.
- The GSAP adapter's info diagnostic `GSAP_SCROLLTRIGGER_OBSERVED` mentions the recorded
  positions.
- A scroll container recorded in only one capture is `uncertain` instead of a `warning`
  (`scroll-added`) or `critical` (`scroll-removed`) when the other capture could not record it:
  _… The baseline was captured without scroll-container recording (MotionPR 0.3.0-alpha or
  earlier, or capture.scrollContainers: false), so this is uncertain; capture it again to compare
  this scroller._ A severity set for the rule still applies.
- Easing-curve and peak-velocity differences of a native scroll whose positions reached the page
  unevenly (some frames without a new position, others with two) are `uncertain`, with the reason
  in the message. Firefox animates native smooth scrolling off the main thread and its positions
  arrive up to a frame late: two runs of one build differed by up to 19% in curve and 73% in peak
  velocity, which was reported as `info` or `warning`. Positions, duration and settling are
  compared as before, and Lenis is not affected.

### Fixed

- Native smooth scrolling read as unsettled in Chromium and WebKit (_Scroller had not settled
  when the checkpoint was captured; add a waitForScrollSettled step_, `uncertain`) even after
  `waitForScrollSettled`. Native positions are recorded when they change, so a scroll whose last
  frame still moved fast ended on a moving sample. When the scroller was still at the end of the
  window (unchanged for 100 ms), a final sample now records that.

### Upgrading

Baselines accepted with `0.3.0-alpha` or earlier have no `scrollLink`. Comparisons against them
keep comparing progress at the same scroll position, with its noise in Firefox and WebKit, until
a new baseline is accepted; nothing else changes for them.

They also have no scroll containers (`settings.scrollContainers` reads as `false`): scenarios
that scroll a container get an `uncertain` _New native scroll motion (native:…)_ until a new
baseline is accepted, and the new `capture.scrollContainers` key adds an `info`
`CONFIG_DIFFERS` note. Checkpoints now wait for containers to stop moving; a container that
scrolls by itself all the time (a ticker moved with `scrollLeft`) belongs in `ignore.selectors`.
`capture.scrollContainers: false` keeps the `0.3.0-alpha` behavior.

### Known limitations

- ScrollTriggers with `containerAnimation` have no positions (theirs lie along another animation,
  not the scroll) and keep the progress comparison.
- Scroll containers inside shadow roots or iframes are not recorded (their scroll events do not
  reach the page's document). A container added, or starting to overflow, after its window opened
  is `partial`: its position before the first scroll event was not observed.
- `scrollTo` steps do not drive a Lenis instance on a container; `wheel` over its `wrapper` does.
- Chromium on Windows jumps instead of animating `behavior: "smooth"` scrolls when the system's
  animation effects are off, as on GitHub's Windows runners. A `scrollTo` step records the jump;
  a smooth scroll the page starts after a click is then a state change, not scroll motion.

## [0.3.0-alpha] — 2026-11-20

The values GSAP ScrollTrigger animations write are sampled and compared (roadmap: scroll-linked
tween values), and the repository's CI runs on Windows (roadmap: Windows in CI). Capture schema
and comparison schema stay at version 2, and the adapter protocol at 1: every new field and
method is optional, so 0.2 captures and custom adapters work unchanged.

### Added

- **ScrollTrigger values.** Scroll-linked GSAP animations (`scrub` and `toggleActions`) are
  sampled at `capture.samples` evenly spaced progress values between the lowest and highest
  progress the page showed in the checkpoint, rendered with `totalTime(t, true)`. Scroll is still
  never replayed. A tween inside a scrubbed timeline is sampled in its own part of the timeline's
  progress. Each sample carries `scrollProgress`; its `windowTime` is when the page first showed
  that progress.
- **Comparison at the same scroll progress**, over the progress both captures reached, so a
  changed parallax distance, fade or color is found, not only a moved `start`/`end`: _Scroll-linked
  translateY differs by up to 120px at the same scroll progress (at 100%: -120px → -240px)_.
  Transforms and opacity use the `trajectory`, `size` and `opacity` thresholds, other properties
  the `keyframes` rule. A moved `start` alone changes progress, not these values, so it is reported
  once. Captures that reached no common progress get one `uncertain` finding.
- Completeness reasons for scroll-linked records: `partial` with _Sampled only where the scroll
  went: 50%–80% scroll progress (the animation runs from 50% to 100%)_, `metadata-only` when the
  scroll never reached the animation's part of the range.
- Adapter protocol: `AdapterAnimation.scrollRange` and `MotionprAdapter.seekProgress(id, progress)`
  for custom adapters with scroll-linked animations; `FrameSample.scrollProgress` in captures.
- Browser tests for ScrollTrigger (scrubbed tween and timeline, `toggleActions`, `scrub: 0.5`,
  partial and missed ranges, two runs of one build, changed distance and fade, moved start, replay
  safety) in Chromium, Firefox and WebKit, and unit tests for the comparison.
- **Windows in CI.** A `chromium on Windows` job runs the unit tests, the browser suites and the
  demo app's expected differences in Chromium on `windows-latest`, and installs and runs the packed
  package in a clean project.

### Changed

- While MotionPR renders a checkpoint at a time (filmstrip frames, the settled screenshot, other
  animations' samples), ScrollTrigger animations show the progress the page showed at that time.
- A checkpoint's motion window extends to the last progress change of a scroll-linked animation,
  such as a `toggleActions` tween still playing after the scroll stopped.
- ScrollTrigger records no longer carry the _metadata only (experimental)_ note: they are
  `complete` when the scroll covered their range. The GSAP adapter's info diagnostic
  `GSAP_SCROLLTRIGGER_METADATA_ONLY` is now `GSAP_SCROLLTRIGGER_OBSERVED`.
- Repeating ScrollTrigger animations (a `repeat` on the scroll-driven tween or timeline) keep
  timing and live progress only, with a note saying so.

### Fixed

- With `scrub: <seconds>`, ScrollTrigger smooths progress with an internal tween of the animation's
  `totalProgress`. It could be recorded as a GSAP animation without an element (seen in WebKit as
  an `uncertain` _Added: gsap on adapter:gsap:…_). It is no longer reported; settling still waits
  for it and replay still freezes it.
- The repository's packaging check and tests could not run on Windows: `scripts/pack-check.mjs`
  now runs npm, npx, pnpm and the installed bin through `cmd.exe` and no longer needs `cp`, the
  documentation checks compare `/`-separated page paths, and the CLI tests link the package with
  a junction instead of a directory symlink.

### Upgrading

Baselines accepted with `0.2.0-alpha` have no samples for ScrollTrigger animations. Comparisons
against them report the completeness change (`metadata-only → complete`) as `uncertain` and
compare no values; accept a new baseline to compare values. Code that looks for the GSAP
diagnostic `GSAP_SCROLLTRIGGER_METADATA_ONLY` should look for `GSAP_SCROLLTRIGGER_OBSERVED`.

### Known limitations

- Progress at the same scroll position under native smooth scrolling is noisy in Firefox and
  WebKit: two runs of one build differed by up to 11% (Firefox) and 28% (WebKit) in MotionPR's
  tests. This is unchanged from `0.2.0-alpha`; the new value comparison is stable in all three
  engines.
- Firefox and WebKit are not tested on Windows; Chromium is.

## [0.2.0-alpha] — 2026-11-15

Firefox and WebKit become supported browser engines next to Chromium, each with its own
baseline. Capture schema and comparison schema stay at version 2: the new fields have defaults,
so 0.1 captures and comparisons read unchanged.

### Added

- **Firefox and WebKit.** `browser.name` accepts `"chromium"`, `"firefox"` and `"webkit"`
  (Playwright 1.65's builds: Chromium 158.0.8127.18, Firefox 159.0, WebKit 27.2). One capture
  pipeline serves all three; the in-page agent uses only Web Animations and DOM features all
  three implement. Native CSS transitions and animations, Web Animations, the GSAP, Anime.js and
  Lenis adapters, and the CLI are tested in each engine, as is the demo app (every intended
  change found, nothing else).
- **Per-browser baselines, captures, comparisons and reports**: `.motionpr/baseline/<browser>/`,
  `captures/<browser>/`, `comparison/<browser>/`, `report/<browser>/`. A run compares each engine
  with its own baseline only; accepting one engine's baseline never touches another's; a capture
  can only become the baseline of the engine it was taken with.
- **Multi-browser runs**: `--browser all` (or `chromium,webkit`, repeatable) on `capture`,
  `compare`, `run` and `baseline accept`. Engines run one after another against one web server;
  the exit code combines them (`2` before `1` before `0`); an engine that fails to launch does not
  stop the others. `report/index.html` lists every engine's report with its result, and the step
  summary has a section per engine. JSON: `{ kind: "motionpr-run", browsers: [...] }`.
- **Cross-browser comparison on request**: `compare --against <browser>` and `--cross-browser`.
  Declared timing and easing are compared as usual; pixel, geometry, keyframe serialization,
  start-offset and scroll differences are `uncertain`; `crossBrowser: true` and a
  `CROSS_BROWSER_COMPARISON` diagnostic mark the result.
- **CLI**: `install [browsers...]` and `install --all`; `--browser` on `capture`, `compare`, `run`,
  `baseline accept`, `report`, `doctor` and `demo`; `MOTIONPR_BROWSER`; `baseline migrate`;
  `baseline status` lists every engine; `doctor` checks every engine's binary and launches the
  selected ones, reporting Web Animations support, timer resolution and frame rate.
- **Launch settings per engine**: Chromium channels (`chrome`, `msedge`) apply to Chromium,
  Firefox channels (`moz-firefox*`) to Firefox, `executablePath` and `args` to the engine in
  `browser.name`, and the new `browser.firefoxUserPrefs` to Firefox.
- **Runtime metadata in every capture**: `environment.browser.channel` and `userAgent`,
  `environment.osRelease`, and `environment.capabilities` (Web Animations features, timer
  resolution, frame interval, device pixel ratio, emulated reduced motion), all read from the
  browser at runtime. `COARSE_TIMERS`, `LOW_FRAME_RATE` and `BROWSER_API_MISSING` diagnostics
  explain how precisely an engine could be observed.
- Comparison diagnostics `CROSS_BROWSER_COMPARISON` and `DEVICE_SCALE_FACTOR_DIFFERS`; error codes
  `BROWSER_MISMATCH` and `BROWSER_DEPENDENCIES_MISSING` (actionable Linux hint).
- Public API: `BROWSER_NAMES`, `parseBrowserSelection`, `browserPaths`, `resolveBaselineDir`,
  `launchBrowser`, `isBrowserInstalled`, `startProjectServers`, `ENGINE_DEPENDENT_CHANGES`,
  `CaptureOptions.browserName`, `CaptureProjectOptions.browserName`, `allowCrossBrowser`, and the
  `BrowserName`, `BrowserPaths` and `BrowserCapabilities` types.
- Documentation: a Browsers section (browser support, cross-browser testing, Chromium, Firefox,
  WebKit) and updated CLI, configuration, CI and reference pages.
- CI runs the browser suites and the demo expectations in Firefox and WebKit, in a matrix next to
  the Chromium job.

### Changed

- **Storage layout.** Captures, comparisons and reports moved into per-engine directories (see
  above). Baselines in the 0.1 layout (`baseline/capture.json`) are still read as the Chromium
  baseline; `motionpr baseline migrate`, or the next `baseline accept`, moves them to
  `baseline/chromium/`. Commit the move. `report/index.html` is now the index of every engine's
  report; each engine's report is `report/<browser>/index.html`.
- `run --json` with one engine adds a `browser` field; `baseline status --json` adds `baselines`
  (per engine) next to `baseline`.
- Terminal output, Markdown summaries and the report's top bar name the engine of each capture.
- `--browser` has no built-in default any more: it falls back to `MOTIONPR_BROWSER`, then to
  `browser.name`.
- Scroll peak velocity is derived between samples observed while the scroller moves, over
  intervals of at least 12 ms. Comparisons of existing Chromium captures can report slightly
  different velocity figures (captures are unchanged).

### Fixed

- Replay seeked clones with times computed from absolute clock readings; float error could land a
  sample just below a `steps()` boundary, which Firefox resolved to the previous step, so the same
  build could sample differently between runs. Seeking now uses window-relative times rounded to
  1 µs, in every engine.
- An animation finished as soon as it was created (`el.animate(…).finish()`, a common
  reduced-motion fallback) was dropped as "started before the interaction" because `finish()`
  back-dates its start. It is now recorded with its timing (`finishedOnCreation`, no samples).
- Scroll settling with fractional scroll positions (Firefox) ended during the slow tail of a Lenis
  ease-out, a few pixels short of the destination; stillness is now judged by the drift over the
  still period.
- Peak scroll velocities derived from two samples 1 ms apart (1 ms timers in Firefox and WebKit)
  reached implausible values ("78 px/ms"), and timing the first move from the re-stamped rest
  sample made the same build's peak velocity differ by up to 90% between WebKit runs.
- With 1 ms timers, a scroller's last still sample and first moved sample can share a timestamp
  (Lenis in WebKit emits both in one millisecond). The moved one was kept as the rest position, so
  the same build's scroll seemed to start a frame's distance later (a false "Scroll starts at"
  warning, 87 px in the demo). The rest sample is now always one from before the movement.
- Firefox returns keyframe offsets in single precision (`0.4000000059604645`); offsets are rounded
  to 6 decimals.
- Trigger latency was measured from a checkpoint window's first interaction instead of the one
  that caused the motion. In "scrollIntoView, waitForAnimations, click" it included the settle wait,
  so two runs of the same build could differ by over 100 ms on a loaded machine (seen in WebKit on
  CI). It is now measured from the last interaction before the motion, which is also the recorded
  `window.trigger`. Latencies are compared only when both captures name the same trigger, so
  baselines from 0.1 do not report a latency change.
- Sampled path and end-value differences of an animation the app cancelled mid-way were graded
  like any other; where a cancelled animation stopped depends on when the cancel ran (a timer under
  load), so they are now `uncertain`. Declared timing changes stay definite.
- The report artifacts page listed a `comparison.json` in the report directory; it lives in
  `.motionpr/comparison/<browser>/`.

### Known limitations

- Only Playwright's builds are tested; WebKit is Playwright's WebKit, not Safari. Installed
  browsers work through `browser.channel` / `executablePath` but are not covered by tests.
- Engines in a multi-browser run run sequentially. Windows is not covered by CI for any engine.
- Headless WebKit renders at 30 fps on macOS and Firefox and WebKit report time in 1 ms steps, so
  live observations (start offsets, scroll samples) are coarser there.
- Cross-browser comparisons are investigative: engine-dependent differences are always
  `uncertain`.

## [0.1.0-alpha.1] — 2026-11-14

The project moved to [`github.com/erenthedeveloper0/motionpr`](https://github.com/erenthedeveloper0/motionpr)
and its website to [`erenthedeveloper0.github.io/motionpr`](https://erenthedeveloper0.github.io/motionpr/).
No change to the capture format, the API or the CLI's behaviour.

### Fixed

- The package's homepage, repository and issue links, the README's links and images, and the
  documentation links printed by the CLI point to the new addresses. In `0.1.0-alpha` they still
  point to `motion-pr`, and its website links no longer resolve.

## [0.1.0-alpha] — 2026-11-13

The first public release, published on npm's `alpha` dist-tag.

Two development versions came before it, `0.1.0-alpha.0` and `0.2.0-alpha.0`. Neither was
published or tagged, so this release collects their work and the version starts again at
`0.1.0-alpha`. Captures written by those builds (capture schema 1 and 2) are read and migrated.

### Added

- **Capture engine.** An in-page agent, injected before the app's scripts, that discovers CSS
  transitions, CSS animations and Web Animations (`document.getAnimations()` every frame and a
  wrapped `Element.prototype.animate`), waits for motion to settle, and replays each checkpoint
  window deterministically: native animations through paused clones, engines with callbacks
  muted. It samples computed styles, decomposed transforms and boxes, renders content-addressed
  filmstrip frames and a settled screenshot, and restores every animation afterwards.
- **Records** for the three kinds of motion: `AnimationRecord` (time → value),
  `TimelineRecord` (GSAP and Anime.js timelines with labels) and `ScrollMotionRecord` (time →
  position, recorded live, never replayed), with per-field provenance (`declared`, `observed`,
  `inferred`, `unavailable`) and correlations between scroll and animations.
- **GSAP adapter** (`@erenthedeveloper0/motionpr/gsap`): tweens, timelines, labels, staggers,
  keyframes, repeats, reversed playback and time scale; GSAP's own ease functions sampled, so any
  ease (CustomEase included) is compared exactly; ScrollTrigger animations as metadata plus a live
  progress trace; `dispose()` and `getDiagnostics()`.
- **Anime.js v4 adapter** (`@erenthedeveloper0/motionpr/animejs`): `wrapAnimate`, `wrapTimeline`,
  `wrapWaapi`, `track`, `dispose`. Per-target records for staggers (function values recorded
  transparently), timelines with labels, custom eases sampled without invented names, and
  `waapi.animate()` animations recorded once.
- **Lenis adapter** (`@erenthedeveloper0/motionpr/lenis`): `motionprLenis.attach(lenis)` records
  `actualScroll`, `animatedScroll`, `targetScroll`, velocity, direction and state without driving,
  reconfiguring or destroying Lenis.
- **Comparison engine.** Three-pass matching (exact, element, fuzzy); timing, easing curves (65
  samples, `compareEasingSamples`), iterations, direction, playback rate, fill, keyframe values,
  sampled trajectories, opacity and size; stagger intervals; timeline duration, repeat, speed and
  labels; scroll position, settle duration, normalized curve, peak velocity, overshoot and lag;
  scroll-linked progress at the same scroll position; pixelmatch of settled screenshots and
  per-frame divergence. Severities from named, overridable rules; low-confidence matches and
  incomplete data reported as `uncertain`.
- **Report viewer.** One offline HTML file: side by side, overlay, onion skin with motion paths,
  wipe, difference and pixel-diff modes; a shared timeline with delays, durations and easing
  curves, frame divergence, scroll and timeline lanes; an inspector with timing tables, easing
  curves and sampled values; a differences explorer with engine filters; keyboard navigation and
  a command menu; Markdown export.
- **CLI.** `init` (framework, package-manager and engine detection; optional GitHub workflow with
  SHA-pinned actions), `install`, `capture`, `compare`, `run`, `baseline accept|status`, `report`,
  `doctor` (including whether each adapter registers in the page) and `demo`. JSON and Markdown
  output, `$GITHUB_STEP_SUMMARY`, exit codes `0`/`1`/`2`, clean shutdown on Ctrl+C.
- **Scenario steps** for navigation, clicks, hovers, pointer moves, typing, key presses, instant
  and smooth scrolling (`scrollTo`, Lenis-aware), real wheel input, and waiting for animations or
  for scroll to settle.
- **Public API**: `defineConfig`, `loadConfig`, `captureProject`, `compareDirs`,
  `compareCaptures`, `writeReport`, easing and value helpers, schemas and types.
- **Demo app** with eleven deliberate motion changes across native CSS, WAAPI, GSAP, Anime.js and
  Lenis, captured by `motionpr demo`.
- **Website** (static, GitHub Pages) built on a real capture of the demo app: a landing page whose
  hero replays one animation's baseline and candidate on one clock, a scroll-driven walk through
  capture → analyze → compare → inspect → report, and the full differences explorer; 61
  documentation pages with search and live components embedded in them (engine demos, timelines,
  easing and scroll laboratories); an interactive demo of the demo app's two variants and its
  report; and a playground that grades changes with MotionPR's own comparison code in the
  browser. Soft navigation between pages, choreographed transitions, and full support for
  reduced motion and keyboard use.

### Security

- Capture and comparison files are validated when read, including asset ids and paths, so a
  capture downloaded from CI cannot make MotionPR read or write outside its directory.
- Reports embed data as inert JSON and render all text as text; they load nothing remote.
- Filled values are never written to captures or reports; inputs are masked in screenshots; query
  values in recorded URLs are redacted by default. MotionPR sends no telemetry.

[0.9.0-alpha]: https://github.com/erenthedeveloper0/motionpr/releases/tag/v0.9.0-alpha
[0.8.0-alpha]: https://github.com/erenthedeveloper0/motionpr/releases/tag/v0.8.0-alpha
[0.7.0-alpha]: https://github.com/erenthedeveloper0/motionpr/releases/tag/v0.7.0-alpha
[0.6.0-alpha]: https://github.com/erenthedeveloper0/motionpr/releases/tag/v0.6.0-alpha
[0.5.0-alpha]: https://github.com/erenthedeveloper0/motionpr/releases/tag/v0.5.0-alpha
[0.4.0-alpha]: https://github.com/erenthedeveloper0/motionpr/releases/tag/v0.4.0-alpha
[0.3.0-alpha]: https://github.com/erenthedeveloper0/motionpr/releases/tag/v0.3.0-alpha
[0.2.0-alpha]: https://github.com/erenthedeveloper0/motionpr/releases/tag/v0.2.0-alpha
[0.1.0-alpha.1]: https://github.com/erenthedeveloper0/motionpr/releases/tag/v0.1.0-alpha.1
[0.1.0-alpha]: https://github.com/erenthedeveloper0/motionpr/releases/tag/v0.1.0-alpha
