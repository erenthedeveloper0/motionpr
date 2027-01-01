---
title: Lottie integration
description: Capture Lottie animations played by lottie-web, with the duration, speed and segments the file declares, through @erenthedeveloper0/motionpr/lottie.
---

# Lottie integration

Since `0.9.0-alpha`.

A Lottie is drawn by its own player, [lottie-web](https://github.com/airbnb/lottie-web): an SVG
whose paths change, or a canvas. A browser sees no animation in either. The player knows all about
it: how many frames the file has and at what rate, which part plays, how often and how fast. The
adapter reads that, and MotionPR records one animation per playback.

**Status:** supported. Tested against lottie-web **5.13.0**; versions outside `>=5.10.2 <6.0.0`
are reported as _untested_. The adapter's browser tests (speed, direction, loops, segments,
markers, interruption, SVG and canvas, replay without callbacks) and the
[adapter conformance suite](../cli/adapter.md) pass in Chromium, Firefox and WebKit.

|         |                                                                                                                                                                           |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Install | `npm install -D @erenthedeveloper0/motionpr`; lottie-web as your app already has it (`npm install lottie-web`). It is not a peer dependency: the adapter never imports it |
| Import  | `import { motionprLottie } from "@erenthedeveloper0/motionpr/lottie"` (browser code, no dependencies, does not bundle lottie-web)                                         |
| Config  | `adapters: [{ name: "lottie", required: true }]`                                                                                                                          |
| Records | `type: "custom"`, `source: "lottie"`, `driver: "javascript"`, one record per playback, on the element the animation plays in                                              |

## Setup

Hand the player to the adapter once. Animations it loads later are found by themselves.

```ts
import lottie from "lottie-web";
import { motionprLottie } from "@erenthedeveloper0/motionpr/lottie";

motionprLottie.register(lottie);

lottie.loadAnimation({
  container: document.querySelector("[data-testid=confetti]")!,
  path: "/confetti.json",
  loop: false,
});
```

When a component library loads the animation for you, and its copy of lottie-web is not yours,
attach the animation it hands out instead. It has to be lottie-web's own animation object, the one
`lottie.loadAnimation()` returns:

```ts
const handle = motionprLottie.attach(animation, { name: "confetti" });
handle.dispose(); // when the component goes away
```

Then capture as usual (`npx motionpr run`). `motionpr doctor` checks that lottie-web is installed,
that its version is in the tested range and that the adapter registers in your page;
`motionpr init` adds the adapter to the config when `lottie-web` is a dependency.

### Is it safe in production?

Yes. Without a capturing MotionPR agent in the page, `register()` and `attach()` return an inactive
handle and add no listener. The module adds about 7 kB gzipped to a bundle; import it only in
builds you capture if that matters.

## API

| Export                                                           | What it does                                                                                                        |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `motionprLottie.register(lottie, { force? })`                    | Observes every animation of a lottie-web player, those it loads later included                                      |
| `motionprLottie.attach(animation, { name?, force? })`            | Observes one animation. `name` is its name in the records; `force` observes without a MotionPR agent (tests)        |
| `motionprLottie.isActive()`                                      | `true` while a capturing agent observes a player or an animation                                                    |
| `SUPPORTED_LOTTIE_RANGE`                                         | The tested range of lottie-web versions                                                                             |
| `LottieHandle`                                                   | What both return: `active`, `getDiagnostics()`, and `dispose()`, which removes the listeners and stops no animation |
| `LottieAnimationLike`, `LottiePlayerLike`, `LottieAttachOptions` | Types of what the two accept; lottie-web's own types fit them                                                       |

`motionprLottie` is the default export too.

## What is captured

| lottie-web                                        | In the record                                                               |
| ------------------------------------------------- | --------------------------------------------------------------------------- |
| Frames and frame rate of the file                 | `timing.duration`, `meta.frames`, `meta.frameRate`                          |
| `setSpeed()`                                      | `timing.playbackRate`                                                       |
| `setDirection(-1)`                                | `timing.direction: "reverse"`                                               |
| `loop: true`, `loop: 2`                           | `timing.iterations`: `"infinite"`, 3 (lottie-web starts over twice)         |
| `playSegments([10, 30])`, `goToAndPlay("marker")` | `meta.segment` (`"10–30"`), `meta.marker`; the duration is that of the part |
| Playing on from the middle                        | `meta.fromFrame`, and `timing.activeDuration` for the part that was left    |
| `pause()` before the end                          | `playState: "paused"`, and `timing.activeDuration` until then               |
| Another playback before the end                   | Two records; the first has `timing.activeDuration` until the second began   |
| `renderer`                                        | `meta.renderer`: `"svg"` or `"canvas"`                                      |

A queue of segments is one record per segment. The start time comes from the player's own frame
counter, so it does not depend on when a listener got to run.

**Names.** A record is named after the animation (`loadAnimation({ name })`), or after the name you
pass to `attach()`, or `lottie`. The element it plays in identifies it, so give the container a
`data-motionpr-id` or a test id.

**Comparison.** A file exported with more frames is a `duration` change, `setSpeed()` a
`playback-rate` change, and so on: the rules are those of every animation
([Severity](../features/severity.md)). What the Lottie draws is compared by the filmstrip and the
settled screenshot.

**Replay.** MotionPR draws a frame with the player's `renderFrame()`, which fires no event: your
`enterFrame`, `loopComplete` and `complete` listeners do not run while a checkpoint is replayed.
A playing animation is held meanwhile, and goes on from the frame it was at.

**With [pixel motion](../features/pixel-motion.md).** A Lottie drawn with `renderer: "canvas"` is a
canvas too, so `capture.pixelMotion` records its picture next to its playback. Leave the canvas out
with `ignore.selectors` only if you need neither: that leaves out both.

## Limitations

- **What moves inside the file** is not in the record: a changed path or easing of a layer, with
  the same number of frames, shows up in the filmstrip's pixels, not as a timing difference.
  `easing` is always `linear`, as the player goes through the file evenly.
- **Frames the page sets itself** (`goToAndStop()` on every scroll event, or from a GSAP tween)
  have no timing. They are not recorded, and `LOTTIE_SCRUBBED` says so. What drives them is
  recorded where MotionPR knows it: the GSAP tween, the scroll.
- **Destroyed animations** (`animation.destroy()`) keep their timing and are not replayed
  (`metadata-only`).
- **`.lottie` files and dotLottie players** (`@lottiefiles/dotlottie-web`) draw with a player of
  their own and are not observed. Use [pixel motion](../features/pixel-motion.md) for them.
- lottie-web's HTML renderer and its worker builds (`lottie_worker`, `lottie_canvas_worker`) are not
  tested.
- The conformance suite passes with one piece of advice: the adapter reports no CSS properties,
  because none change.

## Troubleshooting

| Message                                       | Cause                                                                                                |
| --------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `ADAPTER_MISSING` for `lottie`                | `register()` or `attach()` did not run on the page that was captured                                 |
| No record of an animation that plays          | It was loaded by another copy of lottie-web: attach it, or register that copy                        |
| `LOTTIE_SCRUBBED`                             | The page sets the frames itself; see Limitations                                                     |
| `LOTTIE_PLAYER_FAILED`                        | `getRegisteredAnimations()` threw; attach animations one by one                                      |
| `LOTTIE_OBSERVE_FAILED`, `LOTTIE_SEEK_FAILED` | The player threw while a frame was read or drawn; the message has its error                          |
| `LOTTIE_RESTORE_FAILED`                       | An animation could not be put back after a replay; later checkpoints of the scenario may be affected |
