---
title: Motion budgets
description: Rules every capture is checked against without a baseline — duration ceilings, allowed durations and easing tokens, simultaneous animations and layout properties.
---

# Motion budgets

Unreleased, after `0.6.0-alpha`.

A comparison tells you what changed since the baseline. A budget holds every capture to rules of
its own: how long an interaction's motion may last, which durations and easing curves the design
system allows, how many elements may move at once, and whether layout properties may be animated.
Budgets need no baseline, so they apply from the first capture, in CI as well.

```ts
import { defineConfig } from "@erenthedeveloper0/motionpr";

export default defineConfig({
  baseURL: "http://localhost:3000",
  scenarios: [
    {
      id: "menu",
      steps: [
        { type: "click", selector: "[data-testid=menu-button]" },
        { type: "capture", label: "open" },
      ],
    },
  ],
  budgets: {
    maxDuration: 600,
    maxConcurrent: 8,
    durations: { "--duration-fast": 160, "--duration-base": 240, "--duration-slow": 400 },
    easings: {
      "--ease-out-expo": "cubic-bezier(0.16, 1, 0.3, 1)",
      "--ease-standard": "cubic-bezier(0.2, 0, 0, 1)",
      "--linear": "linear",
    },
    layoutProperties: true,
    overrides: [{ scenarios: ["intro-*"], maxDuration: 1600 }],
  },
});
```

Without `budgets` (or with an empty one), nothing is checked and nothing changes: no output, no
`budgets` field in `--json`, no effect on the exit code.

## Rules

| Rule              | Option                   | Finding                                                                         |
| ----------------- | ------------------------ | ------------------------------------------------------------------------------- |
| `max-duration`    | `maxDuration` (ms)       | A checkpoint's motion runs longer than this after its trigger                   |
| `max-concurrent`  | `maxConcurrent`          | More elements than this move at the same moment within a checkpoint             |
| `duration`        | `durations` (ms)         | An animation's duration is not one of these                                     |
| `easing`          | `easings` (CSS easings)  | An animation's easing curve is not one of these                                 |
| `layout-property` | `layoutProperties: true` | An animation changes a layout property where `transform` or `opacity` would not |

**`max-duration`** measures from the checkpoint's origin (the step that triggered the motion, or
navigation for a `capture` right after `goto`) to the end of the last finite animation, delays
included: a 300 ms transition that starts 200 ms after the click ends at 500 ms. Loops,
scroll-linked animations and instant changes (duration `0`) are left out. Scroll motion (Lenis,
smooth scrolling) is not counted.

**`max-concurrent`** counts elements, not animations: a transition of `opacity` and `transform`
on one element is one element in motion. Each element is in motion from the end of its delay to
the end of its last animation; loops count until the end of the motion window, scroll-linked
animations do not count. A stagger whose members follow one another does not add up; overlaps
under 1 ms do not count.

**`durations`** take a list (`[160, 240, 400]`) or token names mapped to ms. The duration checked is
what is seen: one iteration's duration divided by the playback rate (a GSAP tween of 0.48 s at
`timeScale(2)` lasts 240 ms). Within `tolerance.durationMs` of an allowed value it matches.

**`easings`** take a list or token names mapped to CSS easings (keywords, `cubic-bezier()`,
`steps()`, `linear()`); anything else is refused when the config loads. Curves are compared, not
spellings: `ease` matches `cubic-bezier(0.25, 0.1, 0.25, 1)`. A GSAP or Anime.js ease is compared
through the samples its adapter recorded, so `power2.out` can match the cubic-bezier that
approximates it within `tolerance.easing`. A CSS animation with an easing per keyframe has each
segment's easing checked. An easing MotionPR has no curve for (a custom JavaScript easing without
samples) is not checked.

Durations and easings apply to finite, time-based animations: loops (a spinner's period is rarely
a motion token) and scroll-linked animations are left out, and so are durations an adapter could
not read.

**`layoutProperties`** reports animations that change `width`, `height` (and their `min-`, `max-`
and logical forms), `top`, `right`, `bottom`, `left`, `inset*`, `margin*` or `padding*`: the
browser lays the page out again on every frame of those. Property names are reported in CSS form
(`margin-top`, even when a script animated `marginTop`); a track whose recorded values never
change is not reported. Loops and scroll-linked animations are included.

## Options

| Option                         | Default     | Description                                                                        |
| ------------------------------ | ----------- | ---------------------------------------------------------------------------------- |
| `budgets.maxDuration`          | —           | Ceiling on a checkpoint's motion, in ms from its origin                            |
| `budgets.maxConcurrent`        | —           | Most elements in motion at the same moment                                         |
| `budgets.durations`            | —           | Allowed durations in ms: `number[]` or `Record<token, number>`                     |
| `budgets.easings`              | —           | Allowed CSS easings: `string[]` or `Record<token, string>`                         |
| `budgets.layoutProperties`     | `false`     | Report layout properties that are animated                                         |
| `budgets.tolerance.durationMs` | `1`         | A duration this close to an allowed one matches it; also slack on `maxDuration`    |
| `budgets.tolerance.easing`     | `0.02`      | Largest difference in progress (0–1) at which a curve still matches an allowed one |
| `budgets.overrides`            | `[]`        | Other ceilings for some scenarios or checkpoints (below)                           |
| `budgets.ignore.scenarios`     | `[]`        | Scenario ids (`*` and `?` globs) not checked                                       |
| `budgets.ignore.elements`      | `[]`        | Element keys (`test-id:spinner`, globs) whose animations are not checked           |
| `budgets.severity`             | `{}`        | Severity per rule: `critical`, `warning` (the default), `info` or `off`            |
| `budgets.failOn`               | `"warning"` | Exit 1 for findings at this severity or worse; `never` reports without failing     |

### Overrides

An entry in `overrides` sets `maxDuration` and `maxConcurrent` for the checkpoints it matches:
scenario ids in `scenarios` and checkpoint labels in `checkpoints`, both with `*` and `?` globs
(an entry without one of them matches every scenario or checkpoint). Entries are applied in order,
so a later one wins, and `null` lifts a ceiling:

```ts
overrides: [
  { scenarios: ["intro-*"], maxDuration: 1600 },      // page-load choreography
  { checkpoints: ["toast-*"], maxConcurrent: null },  // no limit for these
],
```

Element keys are those the report and `capture.json` show: `motionpr-id:hero`,
`test-id:spinner`, `id:banner`, or a host chain inside shadow roots
(`test-id:plan-pro >> motionpr-id:glow`); see
[Animation identification](../features/animation-identification.md).

## Where budgets are checked

- **`motionpr capture`** checks each engine's capture and prints the findings. It exits `1` when
  a finding reaches `budgets.failOn` (and `2`, as before, when a scenario failed).
- **`motionpr run`** checks the current capture, with or without a baseline and with
  `--against`, where only the current side is checked. The findings are printed after the
  comparison, added to the report and to `$GITHUB_STEP_SUMMARY`, and an over-budget capture makes
  the run exit `1` even when the comparison passes. With several engines each engine's capture is
  checked.
- **`motionpr report --regenerate`** checks the latest capture again with the current config.
- **`--json`** output of `capture` and `run` carries a `budgets` object (per engine in a
  multi-engine run): `status`, `failOn`, `rules` (those checked), `checked` counts, `counts` per
  severity and `findings`, each with `rule`, `severity`, `scenario`, `checkpoint`, `element`,
  `animations` (record ids), `properties`, `value`, `allowed`, `time` (window ms, for ceilings)
  and `message`.

`motionpr compare` compares two existing captures and does not check budgets.

In the report, the top bar says whether the capture is within budget and how many findings there
are; a checkpoint's inspector lists its findings, with links to the animation concerned and to
the moment a ceiling was crossed, and a track's inspector lists the findings about it.

Budgets are not part of the config hash: changing them adds no `CONFIG_DIFFERS` note to the next
comparison, and leaves captures that [`motionpr merge`](../cli/merge.md) or `baseline accept`
combine compatible.

## In CI

```yaml
- run: npx motionpr run --ci
```

Nothing else is needed: an over-budget capture fails the job with exit `1`, and the step summary
lists the findings. To introduce budgets without failing builds, start with `failOn: "never"` and
tighten it once the findings are resolved, or set the severity of individual rules to `info`.
