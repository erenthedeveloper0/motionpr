---
title: Limitations
description: What this alpha does not do, and where each limitation is documented.
---

# Limitations

MotionPR is in alpha (`0.9.0-alpha`). Everything below is a known limitation of this release, not
a hidden one.

## Browsers and platforms

- **Playwright's builds only.** Chromium, Firefox and WebKit are tested in the builds that match
  the bundled Playwright (1.65). Installed browsers (`browser.channel`, `executablePath`) work
  but are not covered by tests. WebKit is Playwright's WebKit, not Safari.
- **Engines share one machine.** A multi-browser run (`--browser all`) runs them one after
  another, or at the same time with `--parallel` (since `0.7.0-alpha`), when start times and
  latency get noisier; a CI matrix gives each engine a runner of its own.
- **Cross-browser comparisons are investigative.** Pixel, geometry, start-offset and scroll
  differences between two engines are always `uncertain`; each engine is compared with its own
  baseline to find regressions.
- **Live observations are as precise as the engine allows.** Firefox and WebKit report time in
  1 ms steps, and headless WebKit renders at 30 fps on macOS, so start offsets and scroll samples
  are coarser there. See [Browser support](../browsers/support.md#how-the-engines-differ).
- **Timer-driven interruptions are environmental.** When an app cancels or reverses motion from a
  `setTimeout`, where the animation stood at that moment depends on scheduling. Sampled path and
  end-value differences of cancelled animations are `uncertain`.
- **Windows is verified with Chromium only.** The repository's CI runs the unit tests, the
  Chromium browser suites, the demo app's expectations and the packaged CLI on Windows. Firefox
  and WebKit are verified on macOS and Linux.
- **Pixels depend on the platform.** Visual comparison is a warning by default for this reason;
  capture baselines where CI runs ([Baseline management](../ci/baseline-management.md)).

## What can be observed

- Motion drawn by your own `requestAnimationFrame` loop with inline styles is not visible without a
  [custom adapter](custom-adapters.md).
- **What canvases, WebGL and videos show** is recorded only with `capture.pixelMotion` (since
  `0.9.0-alpha`), and then estimated from the pictures: one path per picture, nothing smaller than
  about 1/128 of its longer side, and nothing of pictures from another origin
  ([Pixel motion](../features/pixel-motion.md#limitations)).
- **Motion shorter than a frame** can be missed. Transitions are found while they run, once per
  frame, so one that starts and ends between two frames leaves nothing to see. Frames only get that
  long on an overloaded machine: a 30 ms transition was missed in 9 of 100 WebKit runs with twenty
  browsers at once, and in none of 40 with eight.
- **Scroll is never replayed.** Scroll motion is recorded live; filmstrip frames of scroll windows
  show the final scroll position, and the scroll graph is the source of truth.
- **Scroll-linked tween values** (GSAP ScrollTrigger) are sampled only where the scroll went
  ([GSAP](../integrations/gsap.md#scrolltrigger)): a part of the range the scenario never scrolled
  through has no values to compare. Repeating ScrollTrigger animations are timing and live
  progress only.
- **Scroll-linked progress under native smooth scrolling** in Firefox and WebKit is noisy.
  Progress at the same scroll position relates two live recordings (progress and scroll
  position); in MotionPR's tests with native smooth scrolling, two runs of the same build
  differed by up to 11% in Firefox and 28% in WebKit (none in Chromium), which is reported as an
  `info` or `warning`. Since `0.4.0-alpha`, MotionPR compares the `start`/`end` positions
  ScrollTrigger resolved instead, which were stable in all three engines; progress at the same
  scroll position remains the fallback for captures without them (taken with `0.3.0-alpha` or
  earlier) and for ScrollTriggers with `containerAnimation`
  ([GSAP](../integrations/gsap.md#scrolltrigger)). The values a ScrollTrigger animation writes
  are compared by progress and were stable in all three engines.
- **CSS scroll-driven animations** are recorded as metadata only.
- **Scroll containers** (since `0.4.0-alpha`): native overflow containers are
  recorded, but not inside iframes (their scroll events do not reach the page's document), and
  inside shadow roots only since `0.5.0-alpha`
  ([Shadow DOM](../integrations/shadow-dom.md#scroll-containers)). A container added, or
  starting to overflow, after its window opened is `partial`.
  `scrollTo` steps drive the first attached Lenis instance or a native container, not a Lenis
  instance on a container; `wheel` over its `wrapper` does.
- **Smooth scrolling depends on the platform.** Chromium on Windows jumps instead of animating
  `behavior: "smooth"` scrolls when the system's animation effects are off, as on GitHub's
  Windows runners ([Chromium](../browsers/chromium.md#known-limitations)).
- **Native smooth scrolling in Firefox** runs off the main thread, and its positions reach the
  page up to a frame late. Two runs of one build differed by up to 19% in easing curve and 73% in
  peak velocity in MotionPR's tests; those differences are `uncertain`. Positions, duration and
  settling are stable. Headless engines also move a native scroller once per `wheel` event, so
  the curve of a native `wheel` scroll follows the step's `interval`.
- **Shadow DOM** (since `0.5.0-alpha`): open and closed roots attached by script,
  declarative open roots and nested roots are observed; declarative closed roots, the browser's
  own shadow trees (form controls, media) and iframes are not. Steps and screenshot masks do not
  reach into closed roots, so an input inside one is not masked
  ([Shadow DOM](../integrations/shadow-dom.md#limitations)). Up to `0.4.0-alpha`, CSS motion
  inside shadow roots was not recorded at all (`document.getAnimations()` leaves shadow trees
  out), and Web Animations there were identified without their host.

## Engines

- **GSAP:** Draggable, Observer and Flip are not observed; `new gsap.core.Timeline()` needs
  `track()`; repeating ScrollTrigger animations are timing and live progress only. See
  [GSAP](../integrations/gsap.md).
- **Anime.js:** v3 is not supported; `composition: "blend"` is metadata only; per-keyframe timing
  of `keyframes` is not reconstructed; `createTimer()`, `createAnimatable()`, `createDraggable()`
  and `onScroll()` are not instrumented. See [Anime.js](../integrations/animejs.md).
- **Motion** (since `0.8.0-alpha`): needs Motion 13.5 or newer (verified with 15); layout
  animations whose edges run on springs of their own are timing and spring only; values without
  an element are timing only; `animate()` sequences have no timeline record; `scroll()`,
  `useScroll`, `AnimatePresence`, drag and gestures are not covered by tests yet. See
  [Motion](../integrations/motion.md#limitations).
- **Lottie** (since `0.9.0-alpha`): `lottie-web` only, not dotLottie players; what moves inside the
  file is compared through the filmstrip, not as timing; frames the page sets itself have no timing.
  See [Lottie](../integrations/lottie.md#limitations).
- **Lenis:** `infinite: true` positions wrap and distance metrics assume no wrap; touch scrolling
  is recorded but not generated by steps. See [Lenis](../integrations/lenis.md).

## Runs against a branch

- `run --against` (since `0.7.0-alpha`) builds the base commit from what git tracks: untracked
  files (`.env`) and submodules are not in its worktree, and its build must work with the current
  config's `webServer` command. Scenario `url`s that point at another host are captured from that
  host on both sides.
- The two sides are served on one URL one after the other, never side by side, and a server that
  is already running is not reused.

## Motion budgets

- [Budgets](../configuration/budgets.md) (since `0.7.0-alpha`) check animations, not scroll motion:
  a smooth `scrollTo` does not count towards `maxDuration`. Durations and easings of loops and
  scroll-linked animations are not checked, nor easings MotionPR has no curve for (custom JavaScript
  easings without samples).
- `max-duration` is measured from the checkpoint's origin with the start times the browser
  reports, which Firefox and WebKit round more coarsely than Chromium; keep
  `tolerance.durationMs`, or the ceiling, a frame or two away from what you measure.
- `motionpr compare` does not check budgets; `capture`, `run` and `report --regenerate` do.

## Reduced-motion audit

- The [audit](../configuration/accessibility.md) (since `0.8.0-alpha`) captures every scenario a
  second time. It takes no filmstrips, but the scenarios run in real time again: on the demo app
  in Chromium, 14.5 s on top of the capture's 25 s ([Performance](performance.md)).
- It finds motion that reduced motion leaves in place; it does not decide whether the page
  conforms to WCAG. Essential motion is allowed under 2.3.3, and a pause control meets 2.2.2: the
  audit looks for neither.
- It sees what a capture sees: canvas, WebGL and video are not audited, and motion that starts
  only after an interaction the scenarios do not perform is not either.
- Motion that starts on its own is found when it starts at page load (the audit's added
  checkpoint) or inside a checkpoint's window. A loop started between two checkpoints is not in
  either window, so it is not found.
- `motionpr compare` does not audit; `capture` and `run` do, and `report --regenerate` shows the
  audit the capture holds.

## Recorded scenarios

- [`motionpr record`](../cli/record.md) (since `0.9.0-alpha`) has no step for drags, `<select>`
  options, files, clicks with a modifier key, iframes and other tabs; each is reported when it
  happens. Touch input is not recorded.
- It writes the position of an element in the page when nothing else singles it out. A note names
  those steps, because such a selector breaks when the page changes.
- What a scenario does depends on the state of the page. Every run starts with a fresh browser
  context: a page that remembered something while you recorded (a closed banner, a login) starts
  without it.
- [Storybook](../integrations/storybook.md#limitations) import is tested with Storybook 11.

## Sharded and parallel runs

- `--shard` (since `0.7.0-alpha`) splits the scenario runs in config order, not by how long they
  take: the shard with the slow scenarios takes the longest.
- A shard, like a `--scenario` capture, is compared with its part of the baseline: a scenario
  removed from the config is only reported by a comparison of the whole run (`merge`, then
  `compare`), not by `run --shard`.
- `--workers` above `1` and `--parallel` share one machine: replay is unaffected, but start times
  and latency are observed live and get noisier on a loaded machine. Capture baselines serially
  on slow runners.

## Animated previews

- [Previews](../ci/animated-previews.md) (since `0.7.0-alpha`) are made from the PNG filmstrips: a
  checkpoint captured with JPEG frames, with `frames: false`, or with only scroll motion (which has
  no filmstrip) gets none. Scroll is not replayed in filmstrips either.
- They show the frames the capture recorded, at its frame rate (30 per second by default):
  motion between two frames is not in them. The report's timeline and curves are the reference.
- They play in real time, with no slow motion, and are only made for changed checkpoints.
- `$GITHUB_STEP_SUMMARY` cannot show images, and MotionPR posts no comments: the previews are in
  the report artifact.

## Format and API

- The capture format may still change between minor versions; older captures are migrated when
  they are read. Files written by a newer MotionPR are rejected with an actionable error.
- Adapter protocol 2 (since `0.5.0-alpha`) is frozen until 1.0: it only gains
  optional members. Scroll tracks from custom adapters are recorded as `native` scroll motion (the
  capture format knows Lenis and native scrolling), so native scrolling's uneven-delivery grading
  applies to them.
- The conformance suite (`motionpr adapter check`) has no steps: the page must start the engine's
  animations when it loads, and replay callbacks are checked only when the page reports them to
  `window.__MOTIONPR_CHECK__`. It checks one adapter per run.

The [roadmap](https://github.com/erenthedeveloper0/motionpr/blob/main/ROADMAP.md) lists what is
planned.
