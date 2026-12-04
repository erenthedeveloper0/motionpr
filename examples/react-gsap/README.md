# Lumen · React + GSAP

A studio site in React 19, animated with GSAP 3 through `useGSAP` and built with Vite: a hero
timeline that plays on load, work cards revealed with one staggered tween, and a cart drawer that
slides in and out. GSAP writes inline styles from its own ticker, which browsers do not list as
animations, so the app registers MotionPR's GSAP adapter.

| Scenario | What happens                                    | Recorded as                                                                    |
| -------- | ----------------------------------------------- | ------------------------------------------------------------------------------ |
| `intro`  | The hero timeline plays on load                 | A GSAP timeline, `hero-intro`, with three labelled tweens (`hero-intro@title`) |
| `work`   | “Show work” reveals four cards                  | One GSAP tween with `stagger: 0.08`: four records, one stagger group           |
| `cart`   | The cart opens, then its close button closes it | Two GSAP tweens on the drawer, `cart-in` and `cart-out` (two checkpoints)      |

## Run it

```bash
npm install
npx motionpr install          # the Chromium build MotionPR captures with
npx motionpr capture          # every scenario, on your machine
npx motionpr baseline accept --yes
```

MotionPR builds the app and serves the production build (`npm start`: `vite build`, then
`vite preview` on http://127.0.0.1:4173), the code your users get, and stops the server when it is
done. `npm run dev` is the usual Vite dev server for working on the app.

The last step replaces the committed baseline with one from your machine. The committed one was
captured in CI on Linux, where this example is compared; timing is the same everywhere, but text
renders differently on each operating system, and this example fails on pixel changes too
(`comparison.failOn: "warning"`).

## Try a change

Slow the reveal down: in `src/App.tsx`, change `stagger: 0.08` to `stagger: 0.16` and compare:

```bash
npx motionpr run
```

```text
  ✔ intro@default  unchanged
  ▲ work@default   4 warnings
      ▲ revealed: gsap “work-reveal” on work-2: Starts +80ms later (80ms → 160ms after the window origin; frame-quantized)
      ▲ revealed: gsap “work-reveal” on work-3: Starts +160ms later (160ms → 320ms after the window origin; frame-quantized)
      ▲ revealed: gsap “work-reveal” on work-4: Starts +240ms later (240ms → 480ms after the window origin; frame-quantized)
      ▲ revealed: Stagger interval 80ms → 160ms across 4 elements
  ✔ cart@default   unchanged

  9 matched · 3 changed · 0 added · 0 removed · 6 unchanged

  Result  FAILED  fail on: warning  4 warnings
```

The run exits with code 1. `npx motionpr report --open` plays both versions side by side; undo the
change, or approve it with `npx motionpr baseline accept` if it was intended.

More to try: the drawer's ease (`power3.out` → `back.out(1.7)` is reported with how far the curves
diverge, and that the new one overshoots), its `duration`, or a label position in the hero
timeline such as `"-=0.25"`.

## How it is set up

- [`src/main.tsx`](src/main.tsx) calls `motionprGsap.register(gsap)` once, before React renders
  anything that animates. Outside a MotionPR capture it returns `false` and changes nothing.
- [`src/App.tsx`](src/App.tsx): the hero timeline has an `id` and labels, so findings name it
  (`hero-intro@title`); the reveal tween's `id` names its records (`work-reveal`). The drawer has no
  CSS transform: GSAP owns it from the first render (`gsap.set` with `xPercent`, which is not
  motion and is not recorded), because GSAP would read a transform set in CSS as a pixel offset.
- [`motionpr.config.ts`](motionpr.config.ts): the web server, a dark 960 × 600 viewport,
  `adapters: [{ name: "gsap", required: true }]` (a page that stops registering the adapter fails
  the capture instead of silently recording nothing), the three scenarios, a lean filmstrip and
  `failOn: "warning"`.
- [`.motionpr/`](.motionpr/): the baseline is committed; captures and reports are ignored.

React's StrictMode mounts every component twice in development, and `useGSAP` reverts the first
timeline; MotionPR does not report a timeline that `revert()` emptied, but capturing the production
build avoids development-only behaviour altogether. Build with `NODE_ENV` unset (or `production`):
Vite bundles React's development build when it is set to anything else.

In this repository, [the Examples workflow](../../.github/workflows/examples.yml) runs
`npx motionpr run --ci` here on every pull request. In your own project,
`npx motionpr init --github` writes that workflow.
