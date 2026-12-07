---
title: motionpr run
description: The everyday command — capture, compare with the baseline, write the report, exit with a CI-friendly code.
---

# `motionpr run`

```bash
npx motionpr run [options]
```

1. Load and validate the config, and check that the selected engines are installed.
2. Start configured web servers (or reuse running ones) and wait until they respond.
3. For each engine: capture every scenario, load that engine's baseline, compare, and generate its
   report in `.motionpr/report/<browser>/`, with `summary.md` and an
   [animated preview](../ci/animated-previews.md) of each changed checkpoint (since `0.7.0-alpha`).
4. Write `.motionpr/report/index.html`, which lists every engine's report.
5. Print the summary, and append it to `$GITHUB_STEP_SUMMARY` when that variable is set.
6. Exit with `0`, `1` or `2` ([exit codes](../ci/exit-codes.md)).

With [motion budgets](../configuration/budgets.md) configured (since `0.7.0-alpha`),
step 3 also checks each engine's capture against them, with or without a baseline: the findings
follow the comparison in the terminal, the report and the step summary, `--json` adds a
`budgets` object, and a finding at or above `budgets.failOn` makes the run exit `1` even when the
comparison passes.

With the [reduced-motion audit](../configuration/accessibility.md) on (`--accessibility` or
`accessibility.enabled`, since `0.8.0-alpha`), step 1 captures each engine a second time with
`prefers-reduced-motion: reduce`, and its findings follow the comparison (and the budgets) in the
terminal, the report and the step summary. `--json` adds an `accessibility` object, and a
finding at or above `accessibility.failOn` (`never` by default) makes the run exit `1`. With
`--against`, only the current checkout is audited.

The step summary names where the previews are (it cannot show images), the terminal prints
`Previews  2 animated · …/summary.md` after the report path, and `--json` adds `summaryFile` and
`previews` (per engine with several).

Servers and browsers are stopped on every path, including failures and Ctrl+C.

Accepts every [`capture`](capture.md) filter (`--scenario`, `--viewport`, `--headed`,
`--no-web-server`, …) plus:

| Option                       | Description                                                                                                 |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `--browser <name>`           | `chromium`, `firefox`, `webkit` or `all`; repeatable                                                        |
| `-t, --threshold <severity>` | Override `comparison.failOn`                                                                                |
| `--open`                     | Open the report afterwards                                                                                  |
| `--allow-missing-baseline`   | In CI, exit `0` instead of `2` when no baseline exists                                                      |
| `--against <ref>`            | Compare with a git branch, tag or commit instead of the committed baseline ([below](#against-a-branch))     |
| `--no-summary`               | Do not write `$GITHUB_STEP_SUMMARY`                                                                         |
| `--shard <i/n>`              | Capture and compare part `i` of `n` of the scenario runs ([below](#shards-workers-and-engines-in-parallel)) |
| `--workers <n>`              | Scenario runs captured at the same time (default: `capture.concurrency`)                                    |
| `--parallel`                 | With several engines, run all of them at the same time                                                      |
| `--accessibility`            | Audit reduced motion; `--no-accessibility` turns it off for this run                                        |

## Without a baseline

`run` writes a capture-only report and explains how to approve one. Locally it exits `0`; with
`--ci` (or in a detected CI environment) it exits `2`, because a CI job that compares against
nothing should not pass silently. Pass `--allow-missing-baseline` while you bootstrap. Baselines
are per engine: a Firefox run never compares against the Chromium baseline.

## Against a branch

```bash
npx motionpr run --against main
```

`--against <ref>` (since `0.7.0-alpha`) compares the current checkout with another
commit of the same repository, captured in the same run, instead of with the committed baseline:

1. The ref (a branch, tag, commit or expression such as `origin/main` or `HEAD~1`) is resolved to
   a commit.
2. That commit is checked out into a temporary git worktree, outside the repository, and its
   dependencies are installed there ([`against.install`](../configuration/web-server.md#the-base-commit---against)).
3. The configured web servers build and serve it from there, and every selected engine captures
   it. The servers are stopped and the worktree is removed.
4. The servers start again in the current checkout, which is captured with the same engines, and
   each engine's two captures are compared and reported as usual.

Both sides use the current checkout's config, scenarios and adapter scripts, the same browser
builds and the same machine, so a pull request needs neither a committed baseline nor one
captured on a matching platform. The current side is the working tree as it is, uncommitted
changes included. The committed baseline is neither read nor changed; the capture of the base
commit is kept in `.motionpr/tmp/base/<browser>/` (`compare --baseline` accepts that directory).

It needs `git`, a configured `webServer` (it is how the base commit gets built and served) and a
free `webServer.url`: the two sides are served on that URL one after the other, so
`reuseExistingServer` does not apply and `--no-web-server` is refused. The report, the
`$GITHUB_STEP_SUMMARY` section and `--json` (`against: { ref, commit }`) name the commit. A
scenario that fails at the base commit (because the pull request adds what it clicks, for
example) is reported, and its checkpoints count as new. An unknown ref, a failed install or a
busy URL stops the run with exit `2` before anything is captured; see
[Pull request workflow](../ci/pull-request-workflow.md#strategy-b-compare-against-the-base-branch)
for CI.

## Several engines

`--browser all` (or a list such as `--browser chromium,webkit`) runs the engines one after
another against the same web server. Each engine is captured, compared with its own baseline and
reported on its own; the run ends with one line per engine and the path of the report index. The
exit code covers every engine: `2` if one could not run (or, in CI, had no baseline), otherwise
`1` if one found a regression, otherwise `0`. An engine that fails to launch does not stop the
others, but the run still exits `2`.

With `--json` and several engines the output is
`{ "kind": "motionpr-run", "exitCode", "reportIndex", "browsers": [ … ] }`; with one engine it is
the comparison (or `{ "status": "no-baseline" }`) with a `browser` field, `budgets` when
budgets are configured and `accessibility` when the run audited reduced motion (per engine in
`browsers`). See
[Cross-browser testing](../browsers/cross-browser-testing.md).

## Shards, workers and engines in parallel

Since `0.7.0-alpha`. `--shard`, `--workers` and `--parallel` work as in
[`capture`](capture.md#shards-workers-and-engines-in-parallel). `run --shard 2/4` compares the
shard with the part of the baseline it ran: the other shards' scenarios are left out with a
`PARTIAL_CAPTURE` note, and a scenario removed from the config is only reported by a comparison
of the whole run (a merged capture, or `run` without `--shard`). Each shard job then has its own
exit code, report and step summary; to get one report, `capture --shard` in each job and
[`merge`](merge.md) and `compare` in a last one. With `--against`, the base commit is sharded the
same way.

`run --browser all --parallel` captures, compares and reports every engine at the same time
against one web server (and, with `--against`, captures the base the same way). The output of each
engine is printed whole, in engine order, and the step summary has the engines in that order.

## Examples

```bash
npx motionpr run                         # the everyday loop
npx motionpr run --open -s menu          # one scenario, then open the report
npx motionpr run --ci                    # what the GitHub workflow runs
npx motionpr run -t never --json         # never fail; machine-readable result
npx motionpr run --browser firefox       # Firefox, against the Firefox baseline
npx motionpr run --ci --browser all      # every engine, each against its own baseline
npx motionpr run --against main          # against main, built and captured in this run
npx motionpr run --ci --shard 2/4         # one CI job's part of the scenarios
npx motionpr run --browser all --parallel # every engine at the same time
```

The output of a passing and a failing run is shown in
[First comparison](../getting-started/first-comparison.md).
