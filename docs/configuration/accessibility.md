---
title: Reduced-motion audit
description: Capture every scenario again with prefers-reduced-motion set to reduce, and report the motion it should take away — large translations, zoom, parallax, smooth scrolling and loops — with the WCAG criterion concerned.
---

# Reduced-motion audit

Since `0.8.0-alpha`.

People who turn on _Reduce motion_ (macOS and iOS), _Show animations: off_ (Windows) or _Remove
animations_ (Android) get `prefers-reduced-motion: reduce`. For many of them, with vestibular
disorders among others, motion that travels far, zooms, follows the scroll or loops on its own
causes dizziness and nausea. The audit captures every scenario a second time with that setting
on, and reports what still moves that reduced motion should take away, with the WCAG success
criterion concerned.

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
  accessibility: {
    enabled: true,
    maxDistance: 48,
    ignore: { elements: ["test-id:spinner"] },
    failOn: "never",
  },
});
```

The audit is off until `accessibility.enabled` is `true` or a run passes `--accessibility`.
Findings never fail a run unless `failOn` says so.

## Rules

| Rule                | WCAG                              | Finding                                                                                   |
| ------------------- | --------------------------------- | ----------------------------------------------------------------------------------------- |
| `large-translation` | 2.3.3 Animation from Interactions | An element still travels further than `maxDistance` px                                    |
| `zoom`              | 2.3.3 Animation from Interactions | An element's scale still changes by more than `maxScaleChange`                            |
| `scroll-linked`     | 2.3.3 Animation from Interactions | An animation driven by the scroll (parallax) still moves or scales an element             |
| `smooth-scroll`     | 2.3.3 Animation from Interactions | The page or a container still scrolls smoothly to where it goes, instead of jumping there |
| `autoplay-loop`     | 2.2.2 Pause, Stop, Hide           | Motion that started on its own repeats forever, or plays longer than `maxLoopDuration`    |

Each finding names the element (its key, selector and label, as the report shows them), how far
it moves and how fast (peak px/s between samples), and the success criterion. One element moved
by several animations in a checkpoint (Motion's `x` and `y`, a GSAP tween per property) is one
finding.

**`large-translation`** measures how far an element gets from where it starts, from its replayed
samples: by its translation for animations of `transform` and `translate`, by the centre of its
box for everything else (`top`, `left`, `margin`, an offset path). A scale around a corner does not
count as travel. A fade, or a nudge within `maxDistance`, is what reduced motion usually keeps.

**`zoom`** compares the smallest scale with the largest: `0.8×` to `1×` is a 20% change, and is
reported when `maxScaleChange` is below `0.2`.

**`scroll-linked`** covers animations whose engine ties them to the scroll: GSAP ScrollTrigger,
CSS scroll and view timelines. One that still moves or scales an element by more than a couple of
pixels or percent is reported, however short, with the px it moves per px scrolled when the scroll
positions are known. A scroll-linked fade is not. CSS scroll timelines are recorded without
samples; one that animates a transform is reported without a distance.

**`smooth-scroll`** looks at the scroll motion MotionPR records. Native scrolling is reported when
the scroller has `scroll-behavior: smooth` and passed through several frames on its way;
how a browser animates a mouse wheel is not the page's doing and is not reported. Where the
browser does not animate native smooth scrolling at all
([Chromium on Windows](../browsers/chromium.md#known-limitations) when the system's animation
effects are off, as on GitHub's Windows runners), the page jumps under either setting and there is
nothing to report. Lenis is reported when what it renders trails where it is heading.

**`autoplay-loop`** applies to motion that began without the scenario's interaction: in a
checkpoint at page load, or already running when the step came. A loop that a click starts is a
`large-translation` or `zoom` if it moves far, not a loop. Moving and blinking count
(`transform`, position, size, `opacity`, `visibility`); a colour that cycles does not.

### Loops at page load

Motion that runs before a scenario's first interaction is not part of the checkpoints the
interaction opens. So that loops which play on their own are seen, the reduced-motion capture adds
a checkpoint at page load, labelled `page load (reduced-motion audit)`, to every scenario that
does not begin with a `capture` step. It exists only in the audit: the capture you compare and
approve is unchanged.

### Compared with full motion

The run's own capture is the full-motion side. Each finding says what that capture recorded for the
same animations (`fullMotion`):

| `fullMotion.status` | Meaning                                                                                        |
| ------------------- | ---------------------------------------------------------------------------------------------- |
| `unchanged`         | It moves the same with full motion: the page does not respond to `prefers-reduced-motion` here |
| `changed`           | It moves otherwise with full motion (`fullMotion.distance` says how far): reduced, not removed |
| `absent`            | The full-motion capture did not record it                                                      |

`fullMotion` is `null` in the page-load checkpoint the audit adds, and when the config itself
captures with `browser.reducedMotion: "reduce"`: that capture is audited as it is, without a
second one, and without the page-load checkpoint.

## Options

| Option                           | Default   | Description                                                                       |
| -------------------------------- | --------- | --------------------------------------------------------------------------------- |
| `accessibility.enabled`          | `false`   | Capture every scenario again with `prefers-reduced-motion: reduce` and audit it   |
| `accessibility.maxDistance`      | `48`      | px an element may still travel                                                    |
| `accessibility.maxScaleChange`   | `0.2`     | Largest change of scale, as a fraction of the largest scale (0–1)                 |
| `accessibility.maxLoopDuration`  | `5000`    | ms motion that starts on its own may play; WCAG 2.2.2 sets five seconds           |
| `accessibility.ignore.scenarios` | `[]`      | Scenario ids (`*` and `?` globs) not audited                                      |
| `accessibility.ignore.elements`  | `[]`      | Element keys (`test-id:spinner`, globs) not audited; `window` for the page scroll |
| `accessibility.severity`         | `{}`      | Severity per rule: `critical`, `warning` (the default), `info` or `off`           |
| `accessibility.failOn`           | `"never"` | Exit 1 for findings at this severity or worse; `never` reports without failing    |

Element keys are those the report and `capture.json` show; see
[Animation identification](../features/animation-identification.md).

## Where it runs

- **`motionpr capture`** and **`motionpr run`** make the second capture after the first, with the
  same scenarios, engine, viewports and web server, in a temporary directory removed afterwards.
  It takes no filmstrips and no checkpoint screenshots, whatever the config or a step asks for (a
  `screenshot` step still takes its own), so each checkpoint is reached as in the first capture. `--accessibility` turns the audit on for one run and
  `--no-accessibility` off, whatever the config says. With several engines, each is audited.
- The result is stored in the capture's `capture.json` as `accessibility`
  ([Capture serialization](../advanced/capture-serialization.md#accessibility)), so the report and
  `motionpr report --regenerate` show what the capture found. [`motionpr merge`](../cli/merge.md)
  adds up the audits of the shards; `baseline accept` of a capture of part of the scenarios drops
  the audit from the combined baseline, which it does not describe.
- **The terminal** prints a `Reduced motion` line (`PASSED`, `FINDINGS` or `FAILED`) and the
  findings after the capture summary (and the budgets).
- **`$GITHUB_STEP_SUMMARY`** and the report's `summary.md` get a `Reduced motion` section with a
  table of the findings.
- **The report** shows a _Reduced motion_ badge in the top bar with the number of findings; a
  checkpoint's inspector lists its findings, and a finding leads to the same animation in the
  full-motion capture.
- **`--json`** output of `capture` and `run` carries an `accessibility` object (per engine in a
  multi-engine run): `status`, `failOn`, `rules`, `thresholds`, `checked` (`scenarios`,
  `checkpoints`, `animations` and `scrollers` in the reduced-motion capture,
  `fullMotionAnimations`), `failedScenarios` (whose reduced-motion capture failed: not audited),
  `counts` and `findings`. A finding has `rule`, `severity`, `wcag`, `scenario`, `checkpoint`,
  `element`, `selector`, `label`, `animations`, `scroll`, `properties`, `distance`, `speed`,
  `scrollRate`, `scaleChange`, `duration`, `iterations`, `time`, `fullMotion`, `value`, `allowed`
  and `message`.

`motionpr compare` compares two existing captures and does not audit. The audit is not part of the
config hash: turning it on, or changing its options, adds no `CONFIG_DIFFERS` note.

The second capture runs every scenario again in real time, without filmstrips: on the demo app
in Chromium it took 14.5 s next to the 25 s of the capture itself
([Performance](../advanced/performance.md#where-the-time-goes)). In a large suite, audit in one job
(or on a schedule) rather than in every engine of every pull request:
`npx motionpr capture --accessibility --browser chromium`.

## What it does not decide

The audit finds motion; whether a page conforms to WCAG needs a person. Motion that is essential
to what it shows is allowed under 2.3.3, and 2.2.2 is met by a control that pauses, stops or hides
the motion, which the audit does not look for. Use `ignore.elements` or `severity` for motion you
have reviewed. Canvas, WebGL and video are not recorded (see
[Limitations](../advanced/limitations.md)).

## In CI

```yaml
- run: npx motionpr run --ci --accessibility
```

The findings are in the step summary and the report. To fail the job on them, set
`failOn: "warning"` once the existing ones are resolved or ignored.
