---
title: Support matrix
description: Browsers, runtimes, engines and platforms MotionPR is tested with, and how many real-browser tests cover each.
---

# Support matrix

| Area                                | Supported                                          | How it is verified                                                                                                           |
| ----------------------------------- | -------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Node.js                             | 22.12 or newer                                     | `engines`; `doctor` checks it. Tests run on Node.js 24 (and the package on 22)                                               |
| Chromium                            | Chrome for Testing 158.0.8127.18 (Playwright 1.65) | Every browser test                                                                                                           |
| Firefox                             | Firefox 159.0, Playwright build 1572               | Every browser test except the multi-engine CLI runs                                                                          |
| WebKit                              | WebKit 27.2, Playwright build 2388                 | Every browser test except the multi-engine CLI runs                                                                          |
| Several engines in one project      | Verified                                           | CLI runs with `--browser all` and `--parallel`, per-engine baselines, cross-browser comparison, 0.1 migration                |
| Native CSS transitions / animations | Verified in all three engines                      | Capture engine and engine edge-case tests, demo app                                                                          |
| Web Animations API                  | Verified in all three engines                      | Reversed, cancelled, finished, delayed, keyframed, reused                                                                    |
| CSS scroll-driven animations        | Metadata only                                      | Progress follows scroll                                                                                                      |
| GSAP                                | Verified with 3.15.1 (range `>=3.12 <4`)           | 27 browser tests per engine; ScrollTrigger: live progress, values sampled where the scroll went, positions                   |
| Anime.js                            | Verified with 4.5.0 (range `>=4 <5`)               | 25 browser tests per engine, unit tests; v3 is not supported                                                                 |
| Motion                              | Verified with 15.0.1 (range `>=15 <16`)            | 20 browser tests per engine, unit tests                                                                                      |
| Lottie (lottie-web)                 | Verified with 5.13.0 (range `>=5.10.2 <6`)         | 16 browser tests per engine, unit tests; also run with 5.10.2 and 5.12.2 in Chromium                                         |
| Lenis                               | Verified with 1.3.30 (range `>=1.1 <2`)            | 19 browser tests per engine; scroll motion, never replayed                                                                   |
| Native scroll containers            | Verified in all three engines                      | 12 browser tests per engine: steps, page-driven scrolls, settling, comparison                                                |
| Shadow DOM                          | Verified in all three engines                      | 12 browser tests per engine: open, closed, nested and declarative roots, containers, steps, ignore, comparison               |
| Pixel motion (canvas, WebGL, video) | Verified in all three engines                      | 12 browser tests per engine, unit tests. Canvases drawn by a worker are not read in Firefox                                  |
| Scenario recorder, Storybook import | Verified in all three engines                      | 23 browser tests per engine; Storybook 11                                                                                    |
| Adapter protocol 2                  | Verified in all three engines                      | GSAP, Anime.js, Motion, Lottie and Lenis pass the conformance suite; 25 browser tests per engine for the agent and the suite |
| macOS                               | Verified (arm64), all three engines                | Development machine                                                                                                          |
| Linux                               | Covered by the repository's CI, all three engines  | `ubuntu-latest`, one job per engine                                                                                          |
| Windows                             | Covered by the repository's CI, Chromium           | `windows-latest`: unit tests, Chromium browser suites, demo app, packaged CLI. Firefox and WebKit are not covered            |

## Browser tests per engine

The browser suites run once per engine (`MOTIONPR_TEST_BROWSER=firefox pnpm test:integration`);
CI runs Chromium in the main job, Firefox and WebKit in a matrix, and Chromium again on Windows.

| Suite                                                                                  | Chromium | Firefox | WebKit |
| -------------------------------------------------------------------------------------- | -------: | ------: | -----: |
| Capture engine                                                                         |       14 |      14 |     14 |
| Engine edge cases (transitions, animations, WAAPI, latency, scroll start, determinism) |       17 |      17 |     17 |
| GSAP adapter (incl. ScrollTrigger values and positions)                                |       27 |      27 |     27 |
| Anime.js adapter                                                                       |       25 |      25 |     25 |
| Motion adapter                                                                         |       20 |      20 |     20 |
| Lottie adapter                                                                         |       16 |      16 |     16 |
| Lenis adapter                                                                          |       19 |      19 |     19 |
| Native scroll containers                                                               |       12 |      12 |     12 |
| Shadow DOM                                                                             |       12 |      12 |     12 |
| Pixel motion                                                                           |       12 |      12 |     12 |
| Scenario recorder and Storybook import                                                 |       15 |      15 |     15 |
| Adapter protocol 2 and the conformance suite                                           |       25 |      25 |     25 |
| CLI end to end (incl. `record`, `--against`, budgets, shards and `merge`, previews)    |       34 |      31 |     31 |
| Demo app: every intended change, nothing else (e2e)                                    |       15 |      15 |     15 |

The three CLI tests that only Chromium's run lists start all three engines in one project; they
run once, in the main CI job, where every engine is installed. The Windows job runs the other 31.

"Verified" means covered by automated tests against a real browser in this repository. Outside a
tested range, an adapter reports the engine as _untested_ and keeps running. How the engines
differ, and what is not supported, is in [Browser support](../browsers/support.md).
