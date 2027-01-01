---
title: motionpr record
description: Write a scenario by using the page in a browser window, or from the stories of a Storybook.
---

# `motionpr record`

Since `0.9.0-alpha`.

```bash
npx motionpr record [url] [options]
```

Opens a browser window on the page and writes what you do there as a [scenario](../configuration/scenarios.md):
the steps, a selector for each element, and a checkpoint wherever motion settles. Close the
window, press Enter in the terminal or press Ctrl+C to finish.

```text
◐ motionpr 0.8.0-alpha  ·  record

  → Recording http://localhost:3000/ in Chromium
    Use the page. Pause until motion is over to give it a checkpoint of its own.
    Press Enter here, or close the window, to finish.

  · click [data-testid="menu-toggle"]
  ✔ menu  2 animations
  · press Escape
  ✔ press-escape  2 animations

  ✔ Recorded 6 steps and 2 checkpoints as "home"
  ✔ Replayed it once: the scenario runs, and the same checkpoints move
  ✔ Wrote motion/home.ts
```

```ts
import type { ScenarioConfig } from "@erenthedeveloper0/motionpr";

export default [
  {
    id: "home",
    path: "/",
    steps: [
      { type: "click", selector: '[data-testid="menu-toggle"]' },
      { type: "waitForAnimations" },
      { type: "capture", label: "menu" },
      { type: "press", key: "Escape" },
      { type: "waitForAnimations" },
      { type: "capture", label: "press-escape" },
    ],
  },
] satisfies ScenarioConfig[];
```

`url` is a full URL, a host (`localhost:3000`) or a path of the config's `baseURL` (default `/`).
No config is needed. When there is one, its browser settings, adapters, `identity` attributes and
`ignore.selectors` apply, its `webServer` is started unless the page already answers, and a page
under `baseURL` is written as `path`.

| Option                | Description                                                                                                                                                        |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `-o, --output <file>` | Write a `.ts`, `.mts`, `.js`, `.mjs`, `.cjs` or `.json` file instead of printing the scenario. Named `motionpr.config.*`, the file is a whole config, ready to run |
| `--force`             | Replace an existing output file                                                                                                                                    |
| `--id <id>`           | Scenario id (default: from the page's path, `home` for `/`; with a number when the config already has it)                                                          |
| `--browser <name>`    | Record in `chromium`, `firefox` or `webkit` (one of them)                                                                                                          |
| `--viewport <size>`   | Size of the page, e.g. `390x844`, or the name of a viewport in the config                                                                                          |
| `--no-check`          | Do not replay the recording afterwards                                                                                                                             |
| `--no-web-server`     | Do not start configured web servers                                                                                                                                |
| `--storybook`         | Write a scenario for every story with motion of the [Storybook](../integrations/storybook.md) at `url`                                                             |
| `--story <id>`        | Only these stories (repeatable, comma lists and `*` globs work)                                                                                                    |
| `--still`             | With `--storybook`: also keep stories in which nothing moves                                                                                                       |

## From nothing to a first report

```bash
npx motionpr record http://localhost:3000 -o motionpr.config.ts
npx motionpr run
npx motionpr baseline accept
```

To add a scenario to a config you already have, write it to a file of its own and spread it in:

```ts
import { defineConfig } from "@erenthedeveloper0/motionpr";
import menu from "./motion/menu";

export default defineConfig({
  baseURL: "http://localhost:3000",
  scenarios: [...menu],
});
```

## What is recorded

| You                                              | Steps                                                                                            |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------ |
| click, double click, right click                 | `click`, with `button` and `clickCount`                                                          |
| point at something that reacts with motion       | `hover`. Passing over an element that does not move writes nothing                               |
| type into a field                                | one `fill` with the final value                                                                  |
| press a key outside a field, or Enter, Tab, Esc… | `press`                                                                                          |
| turn the wheel, or scroll with a trackpad        | `wheel`, with `selector` when the pointer is over a scroll container, and `waitForScrollSettled` |
| follow a link                                    | the `click`, then `waitFor` an element only the next page has                                    |
| type another address                             | `goto`                                                                                           |

**Checkpoints.** After something moves, the recorder waits until the page is still
(`capture.settleTime`, at most `capture.waitForAnimationsTimeout`) and writes `waitForAnimations`
and a `capture` named after what you did. An action that moved nothing is only a step. Actions in
quick succession share the last one's checkpoint, as they share its motion. Motion on page load
gets a checkpoint too. With [`capture.pixelMotion`](../features/pixel-motion.md) in the config, what
moves inside a canvas or a video counts as motion here as well.

**Motion that begins later**, such as a toast after a request, gets a `waitFor` step on the
element that appeared. When nothing appeared that a step could wait for, the scenario waits as
long as the motion took to begin, and a note says so.

**Selectors** are tried in this order, and the first that matches exactly the element is used:
`data-motionpr-id`, the test id attribute, role and accessible name
(`role=button[name="Save"]`), then `id`, `name`, `placeholder`, `aria-label` or label. An element
that none of them singles out is found below the nearest ancestor that one does
(`[data-testid="card-2"] >> role=button[name="Buy"]`). When all that is left is a position in
the page, a note names the step: give the element a test id.

**Values of password, card number and one-time code fields never leave the page.** The step reads
an environment variable instead (`value: process.env.MOTIONPR_PASSWORD ?? ""`), and a note names
it. Everything else you type is written to the file: use test data.

**Not recorded**, each with a note: drags, choosing a `<select>` option, choosing a file, clicks
with a modifier key, and anything inside an iframe or in another tab. Touch input and window
resizing are not recorded either.

## The check

After the recording, the scenario runs once without a window, in the same browser and at the same
size. When a step fails, `record` says which and exits `2`; the file is written all the same, so
it can be fixed by hand. When a checkpoint that moved while you recorded is still in the replay, a
warning names it: its motion may depend on timing, or on state the page keeps. The check is
skipped when a recorded password's variable is not set, after Ctrl+C, and with `--no-check`.

`--json` prints `{ scenario, secrets, notes, check: { status, still, error? }, output }`; with
`--storybook`, `{ url, scenarios, stories, output }`.

## From code

`recordScenario()` and `storybookScenarios()` are in the [public API](../advanced/public-api.md#recordscenariooptions).
