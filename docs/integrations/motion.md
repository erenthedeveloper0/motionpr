---
title: Motion integration
description: Capture Motion (formerly Framer Motion) animate(), motion components and layout animations, with their springs, through @erenthedeveloper0/motionpr/motion.
---

# Motion integration

Since `0.8.0-alpha`.

[Motion](https://motion.dev), the library formerly Framer Motion, runs some animations on the Web
Animations API, where MotionPR already sees them, and the rest on its own frame loop, where a
browser sees only styles changing. Motion reports every animation it starts to an inspector hook,
`globalThis.__MOTION_INSPECT__`. The adapter listens there: `animate()`, `motion` components and
layout animations are recorded with their declared springs, and compared as springs.

**Status:** supported. Tested against Motion **15.0.1**; versions outside `>=15.0.0 <16.0.0` are
reported as _untested_. The adapter's browser tests (springs on both paths, tweens, staggers,
loops, velocity, `motion` components, layout animations, replay without callbacks) and the
[adapter conformance suite](../cli/adapter.md) pass in Chromium, Firefox and WebKit. See
[Older versions](#older-versions) for Motion 12–14.

|         |                                                                                                                                                                                                                                                            |
| ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Install | `npm install -D @erenthedeveloper0/motionpr`; Motion as your app already has it (`npm install motion`). Motion is not a peer dependency: the adapter never imports it                                                                                      |
| Import  | `import { createMotionInstrumentation } from "@erenthedeveloper0/motionpr/motion"` (browser code, no dependencies, does not bundle Motion)                                                                                                                 |
| Config  | `adapters: [{ name: "motion", required: true }]`                                                                                                                                                                                                           |
| Records | Motion's frame loop: `type: "custom"`, `source: "motion"`, `driver: "javascript"`, one record per animated value, with `spring` for springs. Values Motion hands to the Web Animations API: `type: "web-animation"`, `source: "motion"`, `driver: "waapi"` |

## Setup

Call `createMotionInstrumentation()` once, in the entry of your app, before Motion's first
animation (Motion reports an animation when it starts). Nothing else changes: `animate()`,
`motion` components, `AnimatePresence` and `layout` work as before.

```ts
// src/main.ts
import { version } from "motion/package.json";
import { createMotionInstrumentation } from "@erenthedeveloper0/motionpr/motion";

createMotionInstrumentation({ version });
```

```ts
// anywhere in the app
import { animate, stagger } from "motion";

animate(".drawer", { x: [-320, 0] }, { type: "spring", stiffness: 300, damping: 30 });
animate(".card", { opacity: [0, 1], y: [24, 0] }, { delay: stagger(0.06), ease: "easeOut" });
```

```tsx
// React
import { motion } from "motion/react";

<motion.div layout transition={{ type: "spring", bounce: 0.2, visualDuration: 0.4 }} />;
```

Then capture as usual (`npx motionpr run`). `motionpr doctor` checks that Motion is installed,
that its version is in the tested range and that the adapter registers in your page;
`motionpr init` adds the adapter to the config when `motion` is a dependency.

### Options

| Option    | Effect                                                                                                                                                                                     |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `version` | Motion's version (`import { version } from "motion/package.json"`). Motion does not publish it in the page; with it, the capture's adapter table shows it and an untested version is named |
| `force`   | Instrument even without a MotionPR agent (tests, debugging)                                                                                                                                |

Without `version`, the adapter reports `MOTION_VERSION_UNKNOWN` (info); `motionpr doctor` still
reads the installed version from `node_modules`.

### Is it safe in production?

Yes. Without a capturing MotionPR agent in the page, `createMotionInstrumentation()` returns an
inactive handle and installs nothing: `globalThis.__MOTION_INSPECT__` stays as it was. The
module adds about 12 kB gzipped to a bundle; import it only in builds you capture if that
matters.

## API

| Export                                                                         | Description                                                                                                                    |
| ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------ |
| `createMotionInstrumentation(options?)`                                        | Starts observing Motion and returns a `MotionInstrumentation` handle (also the default export)                                 |
| `handle.active`                                                                | `true` while MotionPR is capturing the page                                                                                    |
| `handle.getDiagnostics()`                                                      | Health messages (errors caught while observing, replaying or restoring; unknown version; nothing observed)                     |
| `handle.dispose()`                                                             | Stops observing and gives the inspector hook back; unregisters when the last handle is disposed. Never stops or reverts motion |
| `SUPPORTED_MOTION_RANGE`                                                       | The tested version range                                                                                                       |
| `MotionInstrumentation`, `MotionInstrumentationOptions`, `MotionInspectRecord` | The handle, its options, and the structural type of what Motion hands its inspector                                            |

## How it observes Motion

- **No wrapping, no options changed.** The adapter installs a function at
  `globalThis.__MOTION_INSPECT__`. An inspector already there (Motion's developer tools) keeps
  receiving every record, first; `dispose()` puts it back.
- **Values on the Web Animations API** (Motion runs `opacity`, `transform`, `clipPath` and
  `filter` there when it can) are real Web Animations. MotionPR's native collector records them
  with their exact keyframes and timing, and the adapter claims them: they are labelled
  `source: motion`, `driver: waapi`, carry the spring Motion traced into their `linear()` easing,
  and are recorded once, never also as native. Motion animates the transform values of one
  element (`x`, `y`, `scale`…) as one Web Animation; `meta.motionValues` lists them.
- **Values on Motion's frame loop** (separate transform values, colours, sizes, SVG attributes,
  CSS variables, `layout`) are reported by the adapter with their timing, easing or spring. Value
  names become CSS properties: `x`, `y`, `scale`, `rotate` → `transform`, `originX` →
  `transform-origin`, `pathLength` → `stroke-dasharray`, `pathOffset` → `stroke-dashoffset`,
  `attrX` → `attr:x`, `backgroundColor` → `background-color`; the value's own name is the record's
  `name` and `meta.motionValue`.
- **Replay without callbacks.** To sample a frame-loop animation at a time, the adapter asks the
  animation for its value at that time (Motion's `sampleTime()`), writes it to the element's render
  state and lets Motion render it, as it does every frame. `onUpdate`, `onComplete` and motion
  value subscribers never run. Running loops are held for the replay and restarted afterwards;
  every value and inline style is restored.
- **Start times are observed** on the frames after Motion reports an animation.

## What is captured

| Field                  | Source                                                                                                                                                                                                                          |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Duration, delay        | `declared` from the options; a spring's duration is the time Motion's generator takes to rest (`inferred`)                                                                                                                      |
| `repeat`, `repeatType` | Iterations (`Infinity` → `infinite`); `reverse` and `mirror` → `direction: alternate` (`mirror` with a note); `repeatType` and `repeatDelay` in `meta`                                                                          |
| Easing                 | Motion's ease by name (`easeOut`, `backInOut`; a cubic-bezier array as `cubic-bezier()`) with samples from Motion's own function; a spring's easing is its curve, named `spring(stiffness 300, damping 30)`, with exact samples |
| Spring                 | `spring`: what was declared and what it resolves to, below                                                                                                                                                                      |
| Stagger                | One record per element with its own delay; the animations of one `animate()` call share a `group` (`motion:<n>`)                                                                                                                |
| Layout animations      | One record per element (`name: "layout"`) with the spring, and `meta.fromBox` / `meta.toBox` (`x,y,width,height` in page px); `meta.layoutId` for shared layout                                                                 |
| Targets                | DOM and SVG elements; motion values without an element as timing-only records keyed `adapter:motion:value:<name>`                                                                                                               |

### Springs

A record of a spring carries `spring` ([Capture serialization](../advanced/capture-serialization.md#springs)):
the options as declared (`stiffness`, `damping`, `mass`, `bounce`, `visualDuration`, `duration`,
`velocity`, `restDelta`, `restSpeed`; durations in ms), the numbers the value moved between, and
what the spring does, worked out with Motion's own formulas: resolved `stiffness`, `damping` and
`mass`, `dampingRatio` (below 1 it oscillates), `overshoot` (furthest past the target, as a
fraction of the distance), `oscillations`, `settleTime` (ms until it rests by Motion's rule) and
`initialVelocity` (multiples of the distance per second).

Two captures of a spring are compared as springs, under the [`spring` rule](../features/severity.md):

- `Spring overshoot 22.1% → 47.4% of the distance; swings past it 4× (was 2×) (damping 15 → 8)`
- `Spring now overshoots its target by 16.3% of the distance (was 2.8%) (bounce 0.25 → 0.5)`
- `Spring settles 712ms later (793ms → 1505ms)`
- `Spring starts with another velocity: 10× → 0× the distance per second`

instead of a curve that moved and a duration that grew. Overshoot uses the easing thresholds
(`comparison.easing`) and settle time the duration thresholds; a change of initial velocity counts
from a quarter of the distance per second, and is a warning from one, or when the direction
reverses. A change in the curve that none of these explains is reported as `Spring curve: …`.

## Older versions

- **Motion 13.5 to 14** report their animations to the inspector, but run `animate()` on
  elements without the render state the adapter replays: those records keep their timing, easing
  and spring and are metadata-only. `motion` components are not covered by tests there.
- **Before 13.5** Motion has no inspector hook: the adapter observes nothing and reports
  `MOTION_NOTHING_OBSERVED` (info). Values Motion hands to the Web Animations API are still
  recorded, as native Web Animations.
- The `framer-motion` package is built from the same code as `motion`; it is not covered by the
  tests.

## Limitations

- **Layout animations** are replayed from their start and end boxes only when the frames the page
  showed follow those boxes (checked on two frames). One whose edges move on springs of their own
  (interrupted with velocity), or whose transform includes more than a move and a scale, is
  recorded with its timing and spring only, with a note saying why.
- **Motion values without an element** (`animate(motionValue, …)`, `useSpring` values read in
  code) have nothing to sample on screen: timing-only records.
- **An animation that ends before its first frame** is recorded without a start time (a note
  says so).
- **`animate()` sequences** are recorded as their animations; Motion reports no timeline object,
  so there is no `TimelineRecord`.
- `scroll()` and `useScroll`, `AnimatePresence`, drag and gestures are not covered by tests yet.

## Cleanup

`dispose()` gives `globalThis.__MOTION_INSPECT__` back to the inspector that was there before,
forgets what it observed and unregisters from MotionPR when the last handle is disposed. It never
stops or reverts an animation.

## Troubleshooting

| Symptom                                             | Fix                                                                                                                                   |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `ADAPTER_MISSING` for `motion`                      | The page never called `createMotionInstrumentation()`. Call it in the entry of the app                                                |
| `MOTION_NOTHING_OBSERVED`                           | Motion is older than 13.5, or the instrumentation was created after the animations started. Create it before Motion's first animation |
| `MOTION_VERSION_UNKNOWN`                            | Pass `version` from `motion/package.json`                                                                                             |
| A record of a WAAPI animation says `source: native` | Its Web Animation was created before the instrumentation, or by code that is not Motion                                               |
| Layout animation recorded with timing only          | Read its note: its frames did not follow its start and end boxes. Its spring and timing are still compared                            |
| Doctor: outside the tested range                    | MotionPR still runs; please report problems with the Motion version                                                                   |
