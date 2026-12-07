---
title: motionpr merge
description: Put the captures of a sharded run back together into the capture a serial run would have made.
---

# `motionpr merge`

Since `0.7.0-alpha`.

```bash
npx motionpr merge <captures...> [options]
```

A run split with `--shard <index>/<total>` (on [`capture`](capture.md#shards-workers-and-engines-in-parallel)
or [`run`](run.md#shards-workers-and-engines-in-parallel)) leaves one capture per shard, usually in
separate CI jobs. `merge` takes every shard's capture (directories, or capture ids of the
engine's captures) in any order and writes one capture with the scenario runs in run order, every
frame and screenshot, and bundle diagnostics once: what one capture of the whole run would hold.
It becomes the engine's latest capture, so `compare`, `report` and `baseline accept` pick it up
with no arguments.

| Option               | Description                                                                   |
| -------------------- | ----------------------------------------------------------------------------- |
| `-o, --output <dir>` | Write the merged capture to `<dir>` (which must not exist) instead            |
| `--json`             | Print `{ id, dir, browser, shards: [{ id, dir }], scenarios: [ … ] }` instead |

Shards are put together only when they are the shards of one run. `merge` exits `2` with
`MERGE_FAILED` when:

- a capture is not a shard (it was not made with `--shard`);
- shards differ in MotionPR version, config (`configHash`), engine, browser version or channel,
  headless mode, platform, Playwright version, capture settings, `--scenario` / `--viewport`
  filters, or commit;
- a shard is given twice, a shard is missing (`Missing shard 2/4.`), or a scenario run is in two
  shards.

The merged capture keeps the filters the shards shared as its `selection` (none when the run
covered every scenario), and the first shard's environment. When the shards were captured with
the [reduced-motion audit](../configuration/accessibility.md) (since `0.8.0-alpha`), their
findings, failed scenarios and counts add up into the merged capture's `accessibility`.

```bash
npx motionpr merge shards/1 shards/2 shards/3 shards/4
npx motionpr merge shards/* -o merged       # then: npx motionpr compare --current merged
```

A [GitHub Actions matrix](../ci/github-actions.md#sharding-a-large-suite) that shards a run and
merges it in a last job is in the CI guide.
