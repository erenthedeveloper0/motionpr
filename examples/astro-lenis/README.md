# Field Notes · Astro + Lenis

A walking journal built with Astro 7 that scrolls with Lenis: the navigation links glide to their
sections, the mouse wheel scrolls smoothly, and sections fade up the first time they come into view.
Lenis is a scroll engine, not an animation timeline, so MotionPR records where the page actually
was, frame by frame, through its Lenis adapter, and the fade-ups as ordinary CSS transitions.

| Scenario       | What happens                                              | Recorded as                                                              |
| -------------- | --------------------------------------------------------- | ------------------------------------------------------------------------ |
| `journal-link` | The “Journal” link scrolls to its section (Lenis anchors) | Lenis scroll motion, and the transitions of the sections it reveals      |
| `wheel`        | Six wheel steps scroll the page                           | Lenis scroll motion, and the transitions of the routes it brings in view |

Both scenarios wait for the scroll to settle (`waitForScrollSettled`) before the checkpoint, so
the comparison covers the whole glide: distance, settle time, the shape of the progress curve,
peak velocity, overshoot, and Lenis's own settings.

## Run it

```bash
npm install
npx motionpr install          # the Chromium build MotionPR captures with
npx motionpr capture          # every scenario, on your machine
npx motionpr baseline accept --yes
```

MotionPR builds the site and serves it (`npm start`: `astro build`, then `astro preview` on
http://127.0.0.1:4321), and stops the server when it is done. Astro 7 needs Node.js 22.23.4 or
later.

The last step replaces the committed baseline with one from your machine. The committed one was
captured in CI on Linux, where this example is compared; timing is the same everywhere, but text
renders differently on each operating system, and this example fails on pixel changes too
(`comparison.failOn: "warning"`).

## Try a change

Make the scroll heavier: in `src/scripts/scroll.ts`, change `lerp: 0.1` to `lerp: 0.05` (each
frame then closes about 5 % of the remaining distance instead of 10 %) and compare:

```bash
npx motionpr run
```

The run fails (exit code 1) with warnings in both scenarios. Among them, for the journal link:

```text
▲ warning  Lenis scroll: Scroll takes 1388ms → 2787ms to settle (+1399ms)
● info     Lenis scroll: Scroll setting lerp: 0.1 → 0.05
● info     Lenis scroll: Peak scroll velocity 5.54 → 3.2 px/ms (-42%)
▲ warning  css-transition “opacity” on entry-1: Starts +182.8ms later (185.7ms → 368.5ms after the window origin; frame-quantized)
▲ warning  Stagger interval 180ms → 280ms across 3 elements
```

The scroll takes twice as long to settle, and because it arrives later, the journal entries fade
up later and further apart. `npx motionpr report --open` lists every finding and plays both
versions side by side; undo the change, or approve it with `npx motionpr baseline accept` if it
was intended.

More to try: `--reveal-duration` or `--reveal-stagger` in `src/styles/global.css`.

## How it is set up

- [`src/scripts/scroll.ts`](src/scripts/scroll.ts) creates Lenis with `anchors: true` and calls
  `motionprLenis.attach(lenis, { name: "page" })`. Outside a MotionPR capture that does nothing.
- [`motionpr.config.ts`](motionpr.config.ts): the web server, a 960 × 600 viewport,
  `adapters: [{ name: "lenis", required: true }]` (a page that stops attaching Lenis fails the
  capture instead of silently recording nothing), the two scenarios, a lean filmstrip and
  `failOn: "warning"`. It sets `ASTRO_TELEMETRY_DISABLED` for the server, so MotionPR runs never
  send Astro's anonymous usage data.
- `npm start` runs `astro preview --ignore-lock`. Astro 7 sends `astro dev` and `astro preview` to
  the background when it detects an AI coding agent in the environment; MotionPR has to start and
  stop the server itself, and `--ignore-lock` keeps it in the foreground.
- [`.motionpr/`](.motionpr/): the baseline is committed; captures and reports are ignored.

In this repository, [the Examples workflow](../../.github/workflows/examples.yml) runs
`npx motionpr run --ci` here on every pull request. In your own project,
`npx motionpr init --github` writes that workflow.
