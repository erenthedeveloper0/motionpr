---
title: Capture serialization
description: The capture.json and comparison.json formats, schema versions, migrations and validation of untrusted files.
---

# Capture serialization

A capture is a directory with `capture.json` and `assets/` (content-addressed PNG/JPEG frames
and screenshots, `assets/<sha256 prefix>.png`). The JSON is validated with the schemas in
`@motionpr/core` (`captureBundleSchema`, `comparisonResultSchema`) whenever it is read.

**Current versions:** capture schema **2**, comparison schema **2**, report schema 1.

```text
CaptureBundle
├─ environment                browser { name, version, headless, channel, userAgent }, platform,
│                              arch, osRelease, node, playwright, ci, capabilities
├─ settings, configHash, selection?  (the --scenario / --viewport / --shard of a partial capture)
├─ assets: { "<id>.png": { file: "assets/<id>.png", width, height, bytes } }
├─ accessibility?             the reduced-motion audit of the run (see Accessibility below)
└─ scenarios[]: ScenarioResult
   ├─ adapters[]: AdapterStatus        (id, protocol, engineVersion, supportedRange, versionStatus, status, capabilities, diagnostics)
   ├─ steps[], diagnostics[]
   └─ checkpoints[]: Checkpoint
      ├─ window (origin, trigger, latency, end, capped)
      ├─ animations[]: AnimationRecord (type, source, driver, provenance, parent, timing,
      │                                  properties, samples[]: FrameSample, progressTrace,
      │                                  spring?, …)
      ├─ timelines[]: TimelineRecord   (duration, iterations, labels, children, …)
      ├─ scrollMotion[]: ScrollMotionRecord (axis, wrapper, config, samples[]: ScrollSample, …)
      ├─ pixelMotion[]?: PixelMotionRecord  (kind, context, size, clock, samples[]: PixelSample, …)
      ├─ correlations[]: { scroll, animation, kind: "scroll-linked" | "overlap", overlapMs }
      └─ frames[], screenshot
```

Field-level documentation lives in the schema source (`packages/core/src/schema/*.ts`), where
every field has a comment.

## Comparison result

`comparison.json` (`kind: "motionpr-comparison"`, schema version 2):

```text
ComparisonResult
├─ baseline, candidate        capture refs: id, createdAt, motionprVersion, browser, browserName,
│                              platform, configHash
├─ crossBrowser               true when baseline and candidate come from different engines
├─ failOn, failOnUncertain
├─ summary                    status (passed | failed), highestSeverity, counts per severity,
│                             scenario and animation counts
├─ scenarios[]: ScenarioComparison
│  └─ checkpoints[]: CheckpointComparison
│     ├─ animations[]         AnimationComparison: status, match, changes[], easing analysis
│     ├─ stagger[], timelines[], scroll[], pixels[]?
│     ├─ visual               pixelmatch result of the settled screenshots
│     ├─ frameDivergence[]    per-frame pixel ratio
│     └─ latency
├─ differences[]              flat, report-friendly list: severity, category, title, detail, source
└─ assets, diagnostics
```

Each `Change` carries `kind`, `before`, `after`, `delta`, `unit`, `measurement`, `severity`,
`message` and the `rule` that graded it. `differences` is the same information flattened for
lists, filters and the Markdown summary; it is what `--json` consumers usually read.

## Provenance

Records carry `provenance`, a map from field name to how the value was obtained: `declared`
(public API or parameters), `observed` (measured while the page ran), `inferred` (derived from
other values) or `unavailable` (not public; MotionPR did not guess).

## Versioning and migrations

Readers accept older versions and migrate them in memory (`CAPTURE_MIGRATIONS`,
`COMPARISON_MIGRATIONS`). Version 1 → 2 adds `driver`, `provenance`, `parent` and
`progressTrace` to animations, `timelines`, `scrollMotion` and `correlations` to checkpoints and
`adapters` to scenarios; v1 files contain no such data, so the new collections start empty.
Files newer than the installed MotionPR are rejected with an actionable error.

MotionPR 0.2 added fields without changing the schema version, each with a default when it is
missing: `environment.browser.channel` and `userAgent` (`null`), `environment.osRelease` and
`environment.capabilities` (`null`), and in comparisons `browserName` (`"chromium"`, the only
engine before 0.2) and `crossBrowser` (`false`). Captures and comparisons from 0.1 read
unchanged; 0.1 ignores the new fields when it reads 0.2 files.

MotionPR 0.3 added optional `samples[].scrollProgress`. MotionPR 0.4 adds optional `scrollLink`
to animation records (where a scroll-linked animation runs in the scroll, see
[Capture data model](../features/capture-data-model.md#animationrecord)). Both are absent from
older captures, which read unchanged; `0.3.0-alpha` ignores `scrollLink`. MotionPR 0.4 also adds
`settings.scrollContainers`, which reads as `false` when it is missing, because older captures
recorded no scroll containers; `0.3.0-alpha` ignores it. Scroll container records use
the existing `ScrollMotionRecord` shape (`wrapper` set, `sessionId: "container"`).

MotionPR 0.5 adds optional `element.shadowHost` (the host's key, for
elements inside shadow roots) and `settings.shadowRoots`, which reads as `false` when it is
missing: older captures did not look inside shadow roots, and a comparison treats what they
could not see as `uncertain` ([Shadow DOM](../integrations/shadow-dom.md#upgrading-from-040-alpha)).
`0.4.0-alpha` ignores both. It also adds optional `adapters[].protocol`, the
[adapter protocol](custom-adapters.md#protocol-2) each adapter declared (`1` when it declared
none, `null` when it declared one this MotionPR does not support); it is absent for adapters that
never registered and in older captures. The capture schema stays at version 2.

MotionPR 0.7 adds optional `selection` to captures made with `--scenario` or `--viewport`: the
filters as given (`{ scenarios?: string[], viewports?: string[] }`). A comparison with such a
candidate leaves the baseline scenarios outside the selection out (diagnostic `PARTIAL_CAPTURE`)
instead of reporting them as removed. A capture without it covers every scenario, as every older
capture is read; `0.6.0-alpha` ignores it. A capture made with `--shard i/n` also has
`selection.shard`: `{ index, total, keys }`, where `keys` are the scenario runs
(`<scenario>@<viewport>`) the shard captured; it covers exactly those.
[`motionpr merge`](../cli/merge.md) turns the shards of a run back into one capture, without
`shard`. The capture schema stays at version 2.

MotionPR 0.8 adds two optional fields: `spring` on animation records that follow a spring
([Springs](#springs)) and `accessibility` on the capture when the run audited reduced motion
([Accessibility](#accessibility)). Both are absent from older captures, which read unchanged, and
`0.7.0-alpha` ignores both when it reads a 0.8 capture. Comparisons of springs use the existing
change kinds (`easing`, `duration`) with `rule: "spring"`, so `0.7.0-alpha` reads 0.8 comparisons
too. The capture schema stays at version 2 and the comparison schema at version 2.

MotionPR 0.9 adds optional `pixelMotion` to checkpoints
([PixelMotionRecord](../features/capture-data-model.md#pixelmotionrecord)) and
`settings.pixelMotion`, which reads as `false` when it is missing. Comparisons gain optional
`pixels` per checkpoint and optional `pixelKey` on differences. Checkpoints and comparisons have
them only when a capture was made with `capture.pixelMotion`, and the config hash does not change
while the option is off: captures made with it off differ from a 0.8 capture only in
`settings.pixelMotion: false`. `0.8.0-alpha` ignores the new fields. Both schemas stay at version 2.

## Springs

An animation that follows a spring (Motion's `type: "spring"`, see
[Motion](../integrations/motion.md#springs)) carries `spring`, since `0.8.0-alpha`:

| Field                          | Meaning                                                                                                                                                                                            |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `declared`                     | The options as the page passed them: `stiffness`, `damping`, `mass`, `bounce`, `visualDuration` and `duration` (ms), `velocity`, `restDelta`, `restSpeed`. Options the page left unset are absent. |
| `from`, `to`                   | Numeric start and target of the value; `null` for values that are not numbers (the spring then runs over 0..100).                                                                                  |
| `stiffness`, `damping`, `mass` | The physics the options resolve to, the way Motion resolves them (`bounce` and `visualDuration` included).                                                                                         |
| `dampingRatio`                 | Below 1 the spring oscillates; 1 is critically damped.                                                                                                                                             |
| `durationBased`                | Resolved from `duration` and `bounce`: it starts from rest and ends at exactly its duration.                                                                                                       |
| `overshoot`                    | Furthest travel past the target, as a fraction of the distance (0 when it does not go past it).                                                                                                    |
| `oscillations`                 | How many times it swings past the target before it rests.                                                                                                                                          |
| `settleTime`                   | ms until it rests by Motion's rule (`restDelta`, `restSpeed`); `null` when it does not rest within 20 s.                                                                                           |
| `initialVelocity`              | Initial velocity as a multiple of the distance per second; `null` when it moves no distance.                                                                                                       |

Everything but `declared` is computed from the declared options, not measured; the samples of
the same record are what the page drew. A spring's duration is `inferred` in `provenance`.

## Accessibility

A run with the [reduced-motion audit](../configuration/accessibility.md) on stores its result in
`capture.json` as `accessibility`, since `0.8.0-alpha`. It is absent when the run did not audit.

```text
AccessibilityResult
├─ status                     passed | failed (a finding at or above failOn)
├─ failOn                     critical | warning | info | never
├─ rules[]                    the rules that were checked (not turned off)
├─ thresholds                 maxDistance, maxScaleChange, maxLoopDuration
├─ checked                    scenarios, checkpoints, animations, fullMotionAnimations (null
│                             without a full-motion capture), scrollers
├─ failedScenarios[]          scenario keys whose reduced-motion capture failed (not audited)
├─ counts                     critical, warning, info
└─ findings[]: AccessibilityFinding
   ├─ rule, severity, wcag    large-translation | zoom | scroll-linked | smooth-scroll |
   │                          autoplay-loop; WCAG 2.3.3 or 2.2.2
   ├─ scenario, checkpoint, element, selector?, label?
   ├─ animations[], scroll?, properties[]
   ├─ distance, speed, scrollRate?, scaleChange?, duration, iterations?, time?
   ├─ fullMotion              { status: unchanged | changed | absent, distance, scaleChange? },
   │                          or null when the checkpoint was not in the full-motion capture
   └─ value, allowed, message
```

`rule` and `wcag` are stored as plain strings, so a capture written by a later MotionPR with more
rules still reads here. [`motionpr merge`](../cli/merge.md) adds the audits of the shards up.
The reduced-motion capture itself is not kept: only this result is.

## Untrusted input

Captures may come from CI artifacts of pull requests. Asset ids and paths are validated
(`^[A-Za-z0-9_-]+\.(png|jpe?g)$`, `assets/<id>`), so a capture cannot make MotionPR read or write
outside its directory. Reports embed data as inert JSON (`<` escaped), never as code.
