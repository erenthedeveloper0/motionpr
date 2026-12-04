# Orbit · plain HTML

A one-page dashboard with no framework and no build step: a menu panel that slides in, project
cards that rise in one after another, a checklist whose rows slide up, and cards that lift on
hover. MotionPR reads all of it from the browser itself, so this example needs no adapter.

| Scenario     | What happens                           | Recorded as                                                      |
| ------------ | -------------------------------------- | ---------------------------------------------------------------- |
| `entrance`   | The hero and three cards enter on load | CSS animations, the cards staggered by `--rise-stagger` (90 ms)  |
| `menu`       | The menu opens, then Escape closes it  | A CSS transition on the panel (two checkpoints) and the backdrop |
| `tasks`      | “Show tasks” adds five rows            | Web Animations (`element.animate()`), 60 ms apart                |
| `card-hover` | The pointer rests on a card            | CSS transitions of `transform` and `box-shadow`                  |

## Run it

```bash
npm install
npx motionpr install          # the Chromium build MotionPR captures with
npx motionpr capture          # every scenario, on your machine
npx motionpr baseline accept --yes
```

MotionPR starts the site itself (`npm start` serves `site/` on http://127.0.0.1:4180) and stops it
when it is done.

The last step replaces the committed baseline with one from your machine. The committed one was
captured in CI on Linux, where this example is compared; timing is the same everywhere, but text
renders differently on each operating system, and this example fails on pixel changes too
(`comparison.failOn: "warning"`).

## Try a change

Make the menu slower: in `site/styles.css`, change

```css
--panel-duration: 320ms;
```

to `--panel-duration: 560ms;` and compare:

```bash
npx motionpr run
```

```text
  ✔ entrance@default    unchanged
  ▲ menu@default        2 warnings
      ▲ open: css-transition “transform” on menu-panel: Duration 320ms → 560ms (+240ms, +75%)
      ▲ closed: css-transition “transform” on menu-panel: Duration 320ms → 560ms (+240ms, +75%)
  ✔ tasks@default       unchanged
  ✔ card-hover@default  unchanged

  15 matched · 2 changed · 0 added · 0 removed · 13 unchanged

  Result  FAILED  fail on: warning  2 warnings
```

The run exits with code 1. `npx motionpr report --open` plays both versions side by side; undo the
change, or approve it with `npx motionpr baseline accept` if it was intended.

More to try: `--panel-ease` (an easing change is compared as a curve, not as text),
`--rise-stagger` in the same file, or `TASK_STAGGER_MS` in `site/app.js`.

## How it is set up

- [`motionpr.config.mjs`](motionpr.config.mjs): the web server, a 960 × 600 viewport, the four
  scenarios, a lean filmstrip (`capture.frames: { fps: 12, maxFrames: 18 }`) so the committed
  baseline stays small, and `failOn: "warning"`.
- [`site/`](site/): the page. The motion lives in custom properties at the top of `styles.css` and
  in `app.js`. Animations fill `backwards`, not `both`, so a finished entrance does not keep
  holding `transform` and the hover transition can run.
- [`serve.mjs`](serve.mjs): a static server with no dependencies.
- [`.motionpr/`](.motionpr/): the baseline is committed; captures and reports are ignored.

In this repository, [the Examples workflow](../../.github/workflows/examples.yml) runs
`npx motionpr run --ci` here on every pull request. In your own project,
`npx motionpr init --github` writes that workflow.
