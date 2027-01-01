# Roadmap

What comes after `0.9.0-alpha`, roughly in order. Nothing under "Towards a beta" or "Later" is
built yet; what is built is in [the changelog](CHANGELOG.md) and
[Limitations](docs/advanced/limitations.md). Order changes with what users run into; open an
issue to argue for something.

## Done

- **A scenario recorder** (`0.9.0-alpha`). `motionpr record <url>` opens a browser window and writes
  what you do there as scenario steps, with the most robust selectors it finds (test ids, roles,
  labels) and a checkpoint wherever motion settles, then replays the scenario once to check it.
  Passwords never leave the page. `--storybook` turns every story with motion into a scenario, its
  `play` function included. See [`motionpr record`](docs/cli/record.md) and
  [Storybook](docs/integrations/storybook.md).
- **Motion without an adapter: canvas, WebGL and video** (`0.9.0-alpha`). With
  `capture.pixelMotion`, the movement inside canvases and videos is measured from their pictures by
  optical flow (path, direction, duration, easing, speed) and compared like scroll motion. The
  pictures are observed live rather than in the deterministic frames, because a canvas cannot be
  asked for an earlier moment. A Lottie adapter records `lottie-web` with the timing in the file.
  See [Pixel motion](docs/features/pixel-motion.md) and [Lottie](docs/integrations/lottie.md).
- **A Motion adapter** (`0.8.0-alpha`). `animate()`, `motion` components and layout animations of
  Motion (the library formerly Framer Motion), observed through Motion's inspector hook and
  replayed without callbacks; the Web Animations Motion creates are claimed and recorded once.
  Springs are recorded as declared and resolved (damping ratio, overshoot, oscillations, settle
  time, initial velocity) and compared as springs, so a spring that now overshoots, settles later
  or starts with another velocity is named as such. Custom adapters can report springs too. See
  [Motion](docs/integrations/motion.md).
- **A motion accessibility audit** (`0.8.0-alpha`). `--accessibility` (or
  `accessibility.enabled`) captures each scenario a second time with
  `prefers-reduced-motion: reduce` and checks what still moves: large translations, zoom,
  scroll-linked motion, smooth scrolling and loops that play on their own. Findings name the
  element, how far and how fast it moves, whether full motion does the same, and the WCAG success
  criterion (2.3.3, 2.2.2); they are reported in a section of their own and fail a run only when
  `accessibility.failOn` says so. See [Reduced-motion audit](docs/configuration/accessibility.md).
- **Animated previews for pull requests** (`0.7.0-alpha`). Each changed
  checkpoint as an animated PNG, baseline and current side by side on one clock, cropped to where
  elements move, in a `summary.md` next to the report, and report links
  (`#scenario=…&checkpoint=…&t=…`) that open the report at a scenario, a checkpoint and a time.
  See [Animated previews](docs/ci/animated-previews.md).
- **Parallel and sharded runs** (`0.7.0-alpha`). `--shard 2/4` captures one part
  of the scenario runs, and `motionpr merge` puts the shards of a CI matrix back into the capture a
  serial run would have made; `--workers` spreads scenarios over contexts within an engine, and
  `--parallel` runs the engines of a multi-engine run at the same time against one web server.
  See [`motionpr merge`](docs/cli/merge.md) and
  [Sharding a large suite](docs/ci/github-actions.md#sharding-a-large-suite).
- **Motion budgets** (`0.7.0-alpha`). Rules in `budgets` that every capture is
  checked against without a baseline: a ceiling on how long an interaction's motion runs and on
  how many elements move at once, the durations and easing tokens a design system allows
  (compared as curves), and layout properties animated where `transform` would do. `capture` and
  `run` report the findings in the terminal, the report, the step summary and `--json`, and exit
  `1` when one reaches `budgets.failOn`. See [Motion budgets](docs/configuration/budgets.md).
- **Base-branch comparison as a run mode** (`0.7.0-alpha`).
  `motionpr run --against main` checks the base commit out into a temporary git worktree,
  installs its dependencies, builds and serves it with the same `webServer`, captures both sides
  with the same engines on the same machine, and compares them: a pull request needs no committed
  baseline. See [`motionpr run`](docs/cli/run.md#against-a-branch) and
  [Pull request workflow](docs/ci/pull-request-workflow.md#strategy-b-compare-against-the-base-branch).
- **Example projects** (`0.6.0-alpha`). Three standalone projects in
  [`examples/`](examples/README.md): plain HTML, React with GSAP through `useGSAP`, and Astro with
  Lenis, each with scenarios, a baseline captured by CI on Linux and a change to try. The Examples
  workflow compares them with their baselines using the MotionPR of the same commit, and the
  integration tests run them in Chromium, Firefox and WebKit. See
  [Example projects](docs/getting-started/examples.md).
- **Adapter protocol 2** (`0.5.0-alpha`). The adapter contract for custom
  engines is frozen until `1.0` (only optional additions; a breaking change gets a new number
  while protocol 2 keeps working), adapters declare `protocol: 2`, and protocol 1 adapters keep
  working. The agent checks what adapters report: an entry that would make a capture unreadable
  is left out with a diagnostic. The conformance suite, `motionpr adapter check` (and
  `checkAdapter()`), runs 21 checks against an adapter in a real browser; GSAP, Anime.js and Lenis
  pass it in all three engines. See [Custom adapters](docs/advanced/custom-adapters.md).
- **Shadow DOM** (`0.5.0-alpha`). Motion inside open, closed, nested and
  declarative shadow roots is recorded, waited for and replayed; elements there are identified
  through their host (`test-id:plan-pro >> motionpr-id:glow`) with selectors in Playwright's
  chaining syntax that re-find re-rendered elements; scroll containers inside roots are recorded;
  `scroll` and `scrollTo` steps find their elements with Playwright like every other step.
  Declarative closed roots and iframes are not observed. See
  [Shadow DOM](docs/integrations/shadow-dom.md).
- **Nested native scroll containers** (`0.4.0-alpha`). The scroll motion of overflow
  containers is recorded from where they rested, compared and waited for like the document's,
  whether a step or the page scrolls them; `wheel` steps take a `selector` to scroll the
  container under it (`scrollTo` already had one). Containers in iframes are not recorded yet.
  See [Scenarios](docs/configuration/scenarios.md#scroll-motion).
- **Stable ScrollTrigger positions under native smooth scrolling** (`0.4.0-alpha`). Where a
  ScrollTrigger animation runs in the scroll is compared from the `start`/`end` positions
  ScrollTrigger resolved, and its `scrub` and `toggleActions` as scroll settings, instead of
  relating two live recordings; two runs of one build now agree in Chromium, Firefox and WebKit. Captures without positions keep the progress comparison. See
  [GSAP: ScrollTrigger](docs/integrations/gsap.md#scrolltrigger).
- **Windows in CI** (`0.3.0-alpha`). The unit tests, the Chromium
  browser suites, the demo app's expectations and the packaged CLI run on `windows-latest`.
  Firefox and WebKit on Windows are not covered yet.
- **Scroll-linked tween values** (`0.3.0-alpha`). GSAP ScrollTrigger
  animations are sampled at the progress the scroll reached and compared at the same progress, so
  a changed parallax distance is found, not only a moved `start`/`end`. Repeating ScrollTrigger
  animations stay timing-only. See [GSAP: ScrollTrigger](docs/integrations/gsap.md#scrolltrigger).
- **Firefox and WebKit captures, with per-browser baselines** (`0.2.0-alpha`). Chromium, Firefox
  and WebKit through one capture pipeline; baselines, captures, comparisons and reports per
  engine; `--browser all`; explicit cross-browser comparison; every browser suite and the demo
  app's expectations run in each engine. See [Browser support](docs/browsers/support.md).

## Towards a beta

Two features per release, in this order. A beta follows when the capture schema is frozen until
`1.0`, the public API has been reviewed, the documentation is versioned, and everything below is
verified in Chromium, Firefox and WebKit.

### `0.10.0-alpha`

1. **View Transitions.** `document.startViewTransition()` recorded as what it is, one transition
   between an old and a new state: each named group with its old and new box, its timing and easing,
   replayed and compared like other motion, instead of a set of animations on pseudo-elements.
   Same-document transitions first, then those between two pages.
2. **Motion inside iframes.** Animations and scroll containers in same-origin iframes, identified
   through their frame like elements in a shadow root through their host, with steps that reach into
   them, and recorded by `motionpr record`.

### `0.11.0-alpha`

1. **A capture format to rely on.** The review of the capture schema that a beta needs, and an
   optional compact form for large suites, where captures are mostly samples.
2. **Firefox and WebKit on Windows.** Both engines verified in CI like Chromium is today, with what
   is different there documented.

## Later

- Steps for drags, touch gestures, `<select>` options and files, in scenarios and in
  `motionpr record`.
- More than one path per picture, so that two things moving in one canvas are told apart.
- More engines through adapters: dotLottie and Rive players, Web Components libraries, and canvas
  renderers with an animation API of their own.

## Not planned

- A hosted service, accounts or telemetry. MotionPR runs where your code runs.
- Treating uncertain findings as regressions by default.
