---
title: Pixel motion
description: Record and compare what moves inside canvases, WebGL and videos, where no engine reports an animation.
---

# Pixel motion

Since `0.9.0-alpha`.

A canvas has no animations. What a `requestAnimationFrame` loop draws into it, what Three.js or
PixiJS renders and what a `<video>` shows are pictures, and no browser API says how they move.
With `capture.pixelMotion` MotionPR watches the pictures themselves: how far what they show
travels, in which direction, for how long and with what easing.

```ts
// motionpr.config.ts
export default defineConfig({
  baseURL: "http://localhost:3000",
  capture: { pixelMotion: true },
  scenarios: [
    {
      id: "globe",
      steps: [
        { type: "click", selector: "[data-testid=spin]" },
        { type: "waitForAnimations" },
        { type: "capture", label: "spun" },
      ],
    },
  ],
});
```

Nothing changes in your app, and no adapter is needed. It is off by default, because reading
pictures back costs time in the page ([Cost](#cost)). Turning it on changes the config hash, so
accept a new baseline afterwards.

When an engine you use knows its own timing, let it say so: declared timing is exact, and pictures
are only measured. That is what the adapters are for, [Lottie](../integrations/lottie.md) among
them, also when it draws into a canvas.

## What it reports

A canvas in which a square goes farther, for longer and with another easing:

```text
Canvas scene: Picture moves 299px → 419px (+120px)
Canvas scene: Picture moves for 750ms → 1217ms (+467ms)
Canvas scene: Easing of the picture's movement changed: progress deviates up to 26% of the path at 66% of the movement
```

Every finding is `estimated`, and its severity follows the
[rules for pictures](severity.md#pixel-motion-rules). The square above was drawn to go 300 px in
800 ms: an eased movement begins and ends with steps smaller than a pixel, which no picture shows,
so a duration measured from one is a little shorter than the code's. Both captures are measured
the same way.

In the report a picture is a row of the timeline, labelled _Canvas_ or _Video_. Selecting it shows
its path, its progress and its speed for both captures, with the metrics below.

## What is recorded

One record per `<canvas>` and `<video>` that moved, in `checkpoint.pixelMotion`
([Capture data model](capture-data-model.md#pixelmotionrecord)):

- **Canvases** with a 2D, WebGL or WebGL 2 context, and canvases a worker draws through
  `OffscreenCanvas` (not in Firefox, see [Limitations](#limitations)). WebGPU and
  `bitmaprenderer` canvases are read the same way, but no browser test covers them.
- **Videos**, timed on the film's own clock, so a frame the browser showed late is not a change.
  `playbackRate` and `loop` are recorded and compared too.
- Elements inside open and closed [shadow roots](../integrations/shadow-dom.md).

Left out: pictures outside the viewport or hidden, those smaller than 12 px, those that did not
change, and elements matched by [`ignore.selectors`](../configuration/ignore-rules.md). Pictures
are found again by the element's identity like everything else, so give a canvas a
`data-motionpr-id` or a test id when the page has several.

`waitForAnimations` waits until a picture has come to rest. A video that was told to play is waited
for while it loads and until its picture first moves. A picture that never rests, such as a game
loop or a looping background video, is not waited for longer than `capture.maxWindow`; it is
reported as `PIXELS_NEVER_REST`, and only its mean speed is compared. Leave it out with
`ignore.selectors`, or pause it in the scenario.

## How it works

For every frame in which a picture changes, the agent keeps a greyscale copy of at most 128 px on
its longer side. It reads the copy after the page has drawn and before the browser paints, the
only moment at which a WebGL canvas still has its picture, so `preserveDrawingBuffer` is not
needed. Nothing is drawn into your canvases and no context option is changed.

After the checkpoint, MotionPR computes the optical flow from each frame to the next: where each
part of the picture went. The movement of the parts that moved adds up to a path in CSS pixels of
the page. Only the path is stored. The copies are not: a capture holds no picture of a canvas
except the screenshots and filmstrip it always had.

| What the picture does                | What is measured                                                                     |
| ------------------------------------ | ------------------------------------------------------------------------------------ |
| Something moves from A to B          | Distance, direction, duration, easing, peak speed                                    |
| Something turns, grows or comes back | The length of the path the parts took, with tolerances 2.5 times as wide             |
| A fade, a colour change, a cut       | No path (`measure: "change"`): duration and the course of the brightness, not a path |

Like [scroll](../integrations/lenis.md), pictures are observed live and never replayed: a canvas
cannot be asked to draw an earlier moment. Filmstrip frames therefore show a canvas as it was at
the end of the window, and the path is the source of truth.

## Settings

| Option                | Default | Description                                                                                                                    |
| --------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `capture.pixelMotion` | `false` | Record canvases and videos                                                                                                     |
| `comparison.pixels`   |         | Tolerances for distance, direction, duration, easing and speed ([Comparison](../configuration/comparison.md#comparisonpixels)) |

[`motionpr record`](../cli/record.md) takes movement in a picture for motion when the option is on
in the config.

## Cost

Measured with an 800 × 450 canvas on an Apple M5, per frame and picture, in the page's main
thread: 0.3 ms in Firefox, 1.1 ms in Chromium and 2.7 ms in WebKit for a 2D canvas, and 3 to 5 ms
in all three for WebGL, where the picture comes back from the GPU. A page that already needs its
whole frame will run slower while it is captured. Up to six pictures are recorded at the same
time; `PIXEL_SURFACES_LIMITED` says when there were more. A record takes 5 to 9 kB of
`capture.json` per second of movement.

## Limitations

- **Estimated.** The copies have one pixel for about 6 px of an 800 px canvas, and nothing
  smaller than that is told apart. Movement of something two of those pixels wide is followed;
  a particle is not.
- **One path per picture.** Everything that moves in a canvas adds up to one path: two things that
  move in opposite directions cancel out in its direction and distance, and only the length of the
  way they went is left. The record says how the picture moves, not which object in it.
- **Only what the picture shows.** Movement between two frames of the same brightness, or of
  something as bright as what is behind it, cannot be seen.
- **Pictures from another origin** (an image or a video without CORS) make a canvas unreadable
  for every script, MotionPR's included. The record is `metadata-only`, with
  `PIXELS_NOT_READABLE` and how to fix it.
- **Canvases drawn by a worker** are not read in Firefox, which can stand still for ten seconds
  when a page asks for their picture.
- **A video has to play** in the browser that is captured: Playwright's Chromium has no
  proprietary codecs (H.264, AAC). Use WebM for tests.
- **Across engines**, findings are `uncertain`, as everything observed live is.
- The [reduced-motion audit](../configuration/accessibility.md) does not look at pictures.
