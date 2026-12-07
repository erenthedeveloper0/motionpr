---
title: motionpr capture
description: Capture the configured scenarios without comparing them.
---

# `motionpr capture`

```bash
npx motionpr capture [options]
```

Starts the configured web servers, captures the scenarios and stores the capture in
`.motionpr/captures/<browser>/<id>`, marked as that engine's latest. Captures beyond
`output.keep` (5) are removed per engine, oldest first; baselines are never touched. Exits `2` if
any scenario failed, or if a requested engine is not installed (nothing is captured then).

| Option                | Description                                                                                     |
| --------------------- | ----------------------------------------------------------------------------------------------- |
| `-s, --scenario <id>` | Only matching scenario ids; repeatable, comma lists and `*` globs work                          |
| `--viewport <name>`   | Only these viewports; repeatable                                                                |
| `--project <name>`    | Alias of `--viewport`                                                                           |
| `--browser <name>`    | `chromium`, `firefox`, `webkit` or `all`; repeatable, comma lists work                          |
| `--headed`            | Show the browser window                                                                         |
| `--debug`             | Headed, with verbose capture details                                                            |
| `--no-web-server`     | Do not start configured web servers                                                             |
| `-o, --output <dir>`  | Write the capture to `<dir>` instead (`<dir>/<browser>` for several)                            |
| `--shard <i/n>`       | Capture part `i` of `n` of the scenario runs ([below](#shards-workers-and-engines-in-parallel)) |
| `--workers <n>`       | Scenario runs captured at the same time (default: `capture.concurrency`)                        |
| `--parallel`          | With several engines, capture with all of them at the same time                                 |
| `--accessibility`     | Audit reduced motion ([below](#reduced-motion-audit)); `--no-accessibility` turns it off        |

A capture made with `--scenario` or `--viewport` records those filters (`selection`). Compared
with a complete baseline (by `run -s menu`, or `compare`), it is compared with the baseline's
scenarios that the same filters select; the others are left out with a `PARTIAL_CAPTURE` note
rather than reported as removed. Before `0.7.0-alpha`, every other
scenario was reported as a critical _Scenario removed_.

With [motion budgets](../configuration/budgets.md) configured (since `0.7.0-alpha`),
each capture is checked against them and the findings are printed; `--json` adds a `budgets`
object. A finding at or above `budgets.failOn` makes `capture` exit `1` (a failed scenario still
exits `2`).

## Reduced-motion audit

Since `0.8.0-alpha`. With `--accessibility`, or `accessibility.enabled` in the config, each
engine captures the scenarios a second time with `prefers-reduced-motion: reduce` and checks
what still moves ([Reduced-motion audit](../configuration/accessibility.md)). The terminal
prints the findings after the capture:

```text
  Reduced motion  FINDINGS  fail on: never  2 warnings
    ▲ menu@desktop › open · WCAG 2.3.3: test-id:panel still moves 240px at up to 1900px/s with reduced motion; prefers-reduced-motion changes nothing here. Motion an interaction starts must be possib…
    ▲ home@desktop › page load (reduced-motion audit) · WCAG 2.2.2: test-id:marquee repeats forever on its own with reduced motion, moving 600px; prefers-reduced-motion changes nothing here. Motion that starts by itself and las…
```

Without findings the line reads `PASSED` and how many animations still run with reduced motion
(`3 of 7 animations still run`).

The result is stored in `capture.json` as `accessibility`, and `--json` adds it as an
`accessibility` object. A finding at or above `accessibility.failOn` (`never` by default) makes
`capture` exit `1`. `--no-accessibility` skips the audit for one run when the config turns it on.

## Shards, workers and engines in parallel

Since `0.7.0-alpha`. Three ways to spread a capture, each holding what a serial
capture holds:

- **`--shard <index>/<total>`** captures one contiguous part of the selected scenario runs
  (scenario × viewport, in config order; the first shards take one more when they do not divide
  evenly), for CI jobs that each capture a part. The capture records its part in
  `selection.shard`; [`motionpr merge`](merge.md) puts the shards back together. Compared on its
  own, a shard is compared with its part of the baseline (`PARTIAL_CAPTURE`).
- **`--workers <n>`** captures `n` scenario runs at the same time, each in its own browser
  context, like `capture.concurrency` but without changing the config, so the config hash and
  every baseline stay comparable. Replay is deterministic; live observations (start offsets,
  scroll samples) get noisier on a busy machine.
- **`--parallel`** captures with every engine of `--browser all` (or a list) at the same time,
  against the same web server. Each engine's output is held and printed whole, in engine order.

```bash
npx motionpr capture --shard 2/4 -o shards/2     # one CI job's part
npx motionpr merge shards/1 shards/2 shards/3 shards/4
npx motionpr capture --workers 4                 # four scenario runs at a time
npx motionpr capture --browser all --parallel    # three engines at a time
```

## Examples

```bash
npx motionpr capture                               # every scenario, every viewport
npx motionpr capture -s "checkout-*" --viewport mobile
npx motionpr capture --headed -s menu              # watch it run
npx motionpr capture -o ./captures/main            # a capture directory you choose
npx motionpr capture --browser firefox             # one capture, with Firefox
npx motionpr capture --browser all                 # one capture per engine, one after another
```

Without `--browser`, the engine is `MOTIONPR_BROWSER` or the config's `browser.name`. The capture
records the engine and the version the browser reported (`environment.browser`), and what the
engine supports (`environment.capabilities`); see [Browser settings](../configuration/browser.md).

A capture directory written with `-o` can be compared directly:
`npx motionpr compare --baseline ./captures/main --current ./captures/feature`.
