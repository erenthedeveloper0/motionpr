---
title: Animated previews
description: Each changed checkpoint as a short animated image, baseline and current side by side on one clock, in a summary.md next to the report, with links that open the report at that moment.
---

# Animated previews

Unreleased, after `0.6.0-alpha`.

The report shows everything, but it has to be downloaded and opened first. An animated preview
shows one change at a glance: a changed checkpoint as a short animated PNG, the baseline on the
left and the current capture on the right, on one clock and in real time. A bar along the bottom
shows where the clock is in the motion window. The first frame holds for 400 ms and the last for
1.2 s, then the loop starts again.

Whenever `motionpr run`, `motionpr compare` or `motionpr report --regenerate` write a comparison
report, they also write the previews and a `summary.md` that shows them, next to the report:

```text
.motionpr/report/chromium/
├── index.html
├── summary.md                          the run's summary, then the previews
├── summary.json
├── assets/
└── previews/
    ├── 01-navigation-default-open.png
    └── 02-modal-default-open.png
```

`summary.md` starts with the Markdown `run` writes to `$GITHUB_STEP_SUMMARY` (the result, the
scenarios, the differences, budget findings), then has a section per preview: a heading with the
severity, the scenario and the checkpoint (🟠 `navigation@default` › open), and the image
(`previews/01-navigation-default-open.png`) as a link to the report, opened at that checkpoint at
the moment the two sides differ most
(`index.html#scenario=navigation%40default&checkpoint=open&t=292`; see
[report links](../features/html-reports.md#report-links)). Changed checkpoints without a preview
are listed with the reason.

## What is shown

- **Which checkpoints:** those the comparison reports as changed, most severe first, up to
  `previews.max`. Unchanged, added and removed checkpoints have no preview.
- **The frames:** each side's [filmstrip](../features/html-reports.md#stage-centre), picked for
  each moment as the report's stage picks them, so a side whose motion ended holds its last frame
  while the other still moves. Frames come every frame interval of the finer side (30 per second
  by default), at most 240 per preview.
- **The region:** the part of the page where the checkpoint's elements move (their boxes across
  every sample, on either side), with a 24 px margin, at least 320 × 180 CSS px. When nothing
  measurable moves, or the moving part covers most of the viewport, the whole viewport is shown.
  `previews.crop: false` always shows the whole viewport.
- **The size:** each side is scaled down (never up) to fit `previews.size` px; the default 400
  makes a preview at most 806 px wide, which fits a pull request comment.

Each frame after the first stores only the pixels that changed, so a preview whose motion settles
early stays small. On the demo app, ten previews took 4.2 s to write on an Apple M5 and were
77–623 KB each.

## Options

```ts
export default defineConfig({
  // …
  previews: { max: 5, size: 320 },
});
```

| Option             | Default | Description                                                              |
| ------------------ | ------- | ------------------------------------------------------------------------ |
| `previews.enabled` | `true`  | Write previews with each comparison report                               |
| `previews.max`     | `10`    | Most previews per report, most severe checkpoints first; `0` writes none |
| `previews.size`    | `400`   | Largest width and height of each side, in px (64–1280)                   |
| `previews.crop`    | `true`  | Show where elements move rather than the whole viewport                  |

`previews` is not part of the config hash: changing it never makes a baseline incomparable. With
`enabled: false` (or `max: 0`), the `previews/` folder of an earlier report is removed and
`summary.md` has no previews section.

## In pull requests

`$GITHUB_STEP_SUMMARY` cannot show images from the run, so the step summary only says where the
previews are:

```markdown
Animated previews of 2 changed checkpoints, baseline and current side by side: `chromium/summary.md` in the `motionpr-report` artifact.
```

The [generated workflow](github-actions.md) uploads `.motionpr/report`, previews included, as the
`motionpr-report` artifact. Download it and open `chromium/summary.md` in an editor with a
Markdown preview (VS Code, for one), or open the PNG files in a browser: they are animated PNGs,
which Chromium, Firefox and WebKit play. In the report, follow a preview's link to land on its
checkpoint.

MotionPR does not post comments or upload images: its workflow keeps a read-only token. To show
the previews in a pull request comment, a workflow of yours has to host the images where the
comment can load them and post `summary.md` with their URLs.

## Without a preview

| Listed as                       | Why                                                                                                                   |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| no filmstrip frames on one side | A side has no frames: `frames: false` on the checkpoint, `capture.frames.enabled: false`, or only scroll motion moved |
| JPEG frames                     | `capture.frames.format: "jpeg"`: previews are made from PNG frames                                                    |
| beyond `previews.max`           | More changed checkpoints than `previews.max`; the most severe have previews                                           |

`--json` output of `run` and `compare` gives the previews as `previews` (each with `file`,
`scenario`, `checkpoint`, `severity`, `time`, `width`, `height`, `frames` and `bytes`) and the
summary as `summaryFile`.
