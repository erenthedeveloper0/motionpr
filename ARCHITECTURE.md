# Architecture

MotionPR turns motion into data, compares the data, and shows the difference. This page is the
map; the details are in [docs/advanced/architecture.md](docs/advanced/architecture.md) and the
schema sources.

```text
   your app in Chromium, Firefox or WebKit              Node.js
 ┌─────────────────────────────────────────┐   ┌──────────────────────────────────────┐
 │  agent (injected before page scripts)    │   │  runner (@motionpr/capture)           │
 │   ├ native: getAnimations, animate()     │◀──│   scenarios → steps → checkpoints     │
 │   └ adapters: GSAP · Anime.js · Motion   │   │   settle → replay → sample → frames   │
 │      · Lottie · Lenis                    │   │                                       │
 │      (public APIs; no-ops outside        │──▶│  normalize → capture.json + assets/   │
 │       a capture)                         │   └──────────────────────────────────────┘
 └─────────────────────────────────────────┘                    │
                                                                 ▼
                                    ┌──────────────────────────────────────┐
                                    │  comparison (@motionpr/comparison)    │
                                    │   match → compare → grade (rules)     │
                                    │   → comparison.json + diff images     │
                                    └──────────────────────────────────────┘
                                                                 │
                                                                 ▼
                                    ┌──────────────────────────────────────┐
                                    │  report (@motionpr/report)            │
                                    │   one offline HTML file + assets/     │
                                    └──────────────────────────────────────┘
```

## Packages

| Package                                                | Role                                                                                                                                                                                                              | Published                               |
| ------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- |
| `packages/core`                                        | Schemas (capture and comparison v2) and migrations, config schema and resolution, easing, spring and scroll-speed math, the adapter protocol, storage, errors, scenario selection and shard merging, report links | bundled                                 |
| `packages/capture`                                     | The Playwright runner (one runner for Chromium, Firefox and WebKit) and the in-page agent, optical flow for canvases and videos, the scenario recorder                                                            | bundled                                 |
| `packages/comparison`                                  | Matching, animation/stagger/timeline/scroll/spring/picture comparison, severity rules, pixel diff, motion budgets, the reduced-motion audit                                                                       | bundled                                 |
| `packages/report`                                      | The report viewer (React, one HTML file), its generator and the animated previews                                                                                                                                 | bundled                                 |
| `packages/adapters/{gsap,animejs,motion,lottie,lenis}` | Browser-side engine adapters                                                                                                                                                                                      | bundled as entry points                 |
| `packages/cli`                                         | The `motionpr` CLI (and the base-commit worktree of `run --against`) and the public entry points                                                                                                                  | **`@erenthedeveloper0/motionpr`**       |
| `apps/docs`                                            | The website: landing page, documentation, interactive demo, playground                                                                                                                                            | no                                      |
| `fixtures/demo-app`                                    | The demo app with baseline and candidate variants                                                                                                                                                                 | inside the package, for `motionpr demo` |
| `examples/*`                                           | Runnable example projects (plain HTML, React with GSAP, Astro with Lenis) with baselines from CI                                                                                                                  | no                                      |

## Invariants

1. **Motion is data.** Every finding comes from recorded numbers: declared timing, 65-sample
   easing curves, sampled computed styles, recorded scroll positions, pixels.
2. **Replay is deterministic.** Captures sample at chosen times with callbacks muted and restore
   all state afterwards; the same build gives the same data.
3. **Scroll and pictures are observed, never replayed.** Replaying a scroll would re-run the
   application's handlers, and a canvas cannot be asked for an earlier moment.
4. **Adapters use public APIs only**, record provenance instead of guessing, and do nothing when
   MotionPR is not capturing. What they report is checked against the adapter protocol: an
   entry that would make a capture unreadable is left out with a diagnostic, never written.
5. **Uncertainty is not a regression.** Weak matches and incomplete data are `uncertain`.
6. **Old captures keep reading.** Schema changes come with migrations.
7. **Captures are untrusted input.** They are validated, and reports never execute their data.
8. **One baseline per browser engine.** Captures, baselines, comparisons and reports are stored
   per engine; comparing two engines is explicit, and engine-dependent differences are then
   `uncertain`. A requested engine is never replaced by another.

## Where to start reading

- The agent: `packages/capture/src/agent/main.ts`
- Launching an engine: `packages/capture/src/browser.ts`; per-engine storage:
  `browserPaths()` in `packages/core/src/storage.ts`
- The adapter contract: `packages/core/src/protocol.ts` (adapter protocol 2), its rules as code in
  `packages/core/src/adapter-contract.ts`, and the conformance suite in
  `packages/capture/src/conformance.ts` with its in-page probe `packages/capture/src/agent/probe.ts`
- The data model: `packages/core/src/schema/capture.ts` and `comparison.ts`
- The comparison of one pair of animations: `packages/comparison/src/diff-animation.ts`
- The severity rules: `packages/comparison/src/severity.ts`
- Motion budgets, which need no baseline: `packages/comparison/src/budgets.ts` (the result types
  are in `packages/core/src/budgets.ts`)
- Springs: `packages/core/src/spring.ts` and `packages/comparison/src/springs.ts`; the Motion
  adapter: `packages/adapters/motion/src/index.ts`
- The reduced-motion audit: `packages/comparison/src/accessibility.ts` (the result types are in
  `packages/core/src/accessibility.ts`), run by `auditProject()` in `packages/cli/src/api.ts`
  with the config of `packages/cli/src/reduced-motion.ts`
- What moves inside canvases and videos: the agent reads them in
  `packages/capture/src/agent/pixels.ts`, `packages/capture/src/flow.ts` is the optical flow,
  `packages/capture/src/pixels.ts` makes the records, and `packages/comparison/src/pixels.ts`
  compares them; the Lottie adapter: `packages/adapters/lottie/src/index.ts`
- Scroll speeds, for the metrics, the audit and the report's chart alike:
  `packages/core/src/scroll.ts`
- The scenario recorder: `packages/capture/src/agent/recorder.ts` in the page (with
  `recorder-selectors.ts`), `packages/capture/src/record/` in Node: messages to steps
  (`steps.ts`), the written module (`source.ts`), Storybook (`storybook.ts`); the command is
  `packages/cli/src/commands/record.ts`
- Which scenarios a capture covers (`--scenario`, `--viewport`, `--shard`):
  `packages/core/src/selection.ts`; merging shards and partial baselines:
  `packages/core/src/merge.ts`
- Runs against another commit: `packages/cli/src/against.ts`
- Animated previews: `packages/report/src/generator/previews.ts` and the APNG writer `apng.ts`
  beside it; report links: `packages/core/src/report-link.ts`
