---
title: GitHub Actions
description: The least-privilege workflow motionpr init --github writes, and what each step does.
---

# GitHub Actions

```bash
npx motionpr init --github
```

writes `.github/workflows/motionpr.yml`. This is the file it generated for an npm project:

```yaml title=".github/workflows/motionpr.yml"
# MotionPR: animation regression checks.
# See https://github.com/erenthedeveloper0/motionpr/blob/main/docs/ci/github-actions.md
# Third-party actions are pinned to full commit SHAs; Dependabot can keep them updated.
name: MotionPR

on:
  pull_request:
  push:
    branches: [main]

permissions:
  contents: read

jobs:
  motion:
    runs-on: ubuntu-latest
    timeout-minutes: 20
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
      - uses: actions/setup-node@949feb2413d6458794dcd2491c4babbbce0c15c1 # v7.1.0
        with:
          node-version: 24
          cache: npm
      - run: npm ci
      # Installs the engine in browser.name; list engines to install more (e.g. chromium firefox).
      - name: Install the browser for MotionPR
        run: npx motionpr install --with-deps
      - name: Run MotionPR
        run: npx motionpr run --ci
      - name: Upload MotionPR report
        if: ${{ always() }}
        uses: actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9 # v7.0.2
        with:
          name: motionpr-report
          path: .motionpr/report
          if-no-files-found: ignore
          retention-days: 14
```

With pnpm it adds `pnpm/action-setup` and runs `pnpm install --frozen-lockfile` and
`pnpm exec motionpr`; with yarn, `yarn install --frozen-lockfile` and `yarn motionpr`. The
workflow uses Node.js 24; change `node-version` if your project needs another.

## What each step does

| Step                           | Notes                                                                                                                                                         |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `motionpr install --with-deps` | The engine in `browser.name` (Chromium by default) plus its system libraries on the Ubuntu runner                                                             |
| `motionpr run --ci`            | Captures, compares with the committed `.motionpr/baseline/<browser>`, writes the report, appends the summary to `$GITHUB_STEP_SUMMARY`, exits `0`, `1` or `2` |
| Upload report                  | Runs even when the previous step failed (`always()`), so a regression always comes with its report                                                            |

The summary on the run page is the Markdown shown in
[motionpr compare](../cli/compare.md#markdown-output). The job fails on exit `1` (a difference
reached `comparison.failOn`) and `2` (an error, or no baseline yet; pass
`--allow-missing-baseline` while bootstrapping).

## Several browsers

Run each engine as its own job, so they run in parallel and report separately. `fail-fast: false`
keeps one engine's regression from cancelling the others:

```yaml
jobs:
  motion:
    name: motion (${{ matrix.browser }})
    runs-on: ubuntu-latest
    timeout-minutes: 20
    strategy:
      fail-fast: false
      matrix:
        browser: [chromium, firefox, webkit]
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
      - uses: actions/setup-node@949feb2413d6458794dcd2491c4babbbce0c15c1 # v7.1.0
        with:
          node-version: 24
          cache: npm
      - run: npm ci
      - run: npx motionpr install ${{ matrix.browser }} --with-deps
      - run: npx motionpr run --ci --browser ${{ matrix.browser }}
      - if: ${{ always() }}
        uses: actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9 # v7.0.2
        with:
          name: motionpr-report-${{ matrix.browser }}
          path: .motionpr/report
          if-no-files-found: ignore
          retention-days: 14
```

Or keep one job: `npx motionpr install --all --with-deps` and `npx motionpr run --ci --browser all`
(the engines run one after another, or at the same time with `--parallel`; the step summary has a
section per engine, in engine order, and
`.motionpr/report/index.html` lists every engine's report). Every engine needs its own committed
baseline in `.motionpr/baseline/<browser>/`. WebKit needs the most system libraries; the Ubuntu
runners Playwright supports install them with `--with-deps`. See
[Cross-browser testing](../browsers/cross-browser-testing.md).

## Sharding a large suite

Since `0.7.0-alpha`. When one job takes too long, split the scenario runs over a
matrix with `--shard`, then merge the shards and compare the whole run in a last job, so the
pull request gets one report and one exit code:

```yaml
jobs:
  capture:
    name: capture (${{ matrix.shard }}/4)
    runs-on: ubuntu-latest
    timeout-minutes: 20
    strategy:
      fail-fast: false
      matrix:
        shard: [1, 2, 3, 4]
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
      - uses: actions/setup-node@949feb2413d6458794dcd2491c4babbbce0c15c1 # v7.1.0
        with:
          node-version: 24
          cache: npm
      - run: npm ci
      - run: npx motionpr install --with-deps
      - run: npx motionpr capture --ci --shard ${{ matrix.shard }}/4 -o shards/${{ matrix.shard }}
      - if: ${{ !cancelled() }}
        uses: actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9 # v7.0.2
        with:
          name: motionpr-shard-${{ matrix.shard }}
          path: shards/${{ matrix.shard }}
          if-no-files-found: ignore
          retention-days: 1

  compare:
    needs: capture
    if: ${{ !cancelled() }}
    runs-on: ubuntu-latest
    timeout-minutes: 10
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
      - uses: actions/setup-node@949feb2413d6458794dcd2491c4babbbce0c15c1 # v7.1.0
        with:
          node-version: 24
          cache: npm
      - run: npm ci
      - uses: actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333 # v8.0.2
        with:
          pattern: motionpr-shard-*
          path: shards
      - run: npx motionpr merge shards/motionpr-shard-*
      - run: npx motionpr compare --format markdown >> "$GITHUB_STEP_SUMMARY"
      - if: ${{ always() }}
        uses: actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9 # v7.0.2
        with:
          name: motionpr-report
          path: .motionpr/report
          if-no-files-found: ignore
          retention-days: 14
```

Every shard job must capture the same commit with the same browser build on the same platform:
`merge` refuses shards that differ (`MERGE_FAILED`), and a missing shard. The capture jobs run on
the same runner image, so they match. `fail-fast: false` and `!cancelled()` keep the shards and
the comparison going when one shard's capture exits `1` ([motion budgets](../configuration/budgets.md)
are checked in each shard job) or `2` (a failed scenario); the shard's job still fails. The
comparison job needs no browser.

Alternatively, `run --ci --shard ${{ matrix.shard }}/4` in each job compares each part with its
part of the baseline, with a report and an exit code per job. See
[`motionpr merge`](../cli/merge.md).

## Auditing reduced motion

Since `0.8.0-alpha`, `--accessibility` (or `accessibility.enabled`) adds the
[reduced-motion audit](../configuration/accessibility.md) to a run: a second capture with
`prefers-reduced-motion: reduce`, whose findings go into the step summary, the report and the
exit code (only when `accessibility.failOn` says so). The second capture runs the scenarios again
in real time (without filmstrips, about 60% of the first on the demo app), so a large suite can
audit in one engine:

```yaml
- run: npx motionpr run --ci --accessibility --browser chromium
```

With shards, each shard job audits its scenarios, and `merge` adds the audits up.

## Next

- [Pull request workflow](pull-request-workflow.md): two ways to set up the comparison.
- [Baseline management](baseline-management.md): approving changes, capturing on Linux.
- [Report artifacts](report-artifacts.md): downloading and opening reports.
- [Security](security.md): why `contents: read` and `pull_request` are enough.
