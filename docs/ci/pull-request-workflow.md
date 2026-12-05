---
title: Pull request workflow
description: Review motion changes in pull requests — against a committed baseline, or against the base branch.
---

# Pull request workflow

## Strategy A: a committed baseline

The default. The approved baseline lives in `.motionpr/baseline/` on your main branch.

1. A pull request changes some motion.
2. CI runs `motionpr run --ci` and fails if a difference reaches `comparison.failOn`.
3. The author downloads the report artifact and reviews it.
4. **Regression:** fix the code and push. **Intended:** approve the new capture and commit the
   updated baseline to the same pull request:

   ```bash
   npx motionpr run
   npx motionpr baseline accept --yes
   git add .motionpr/baseline && git commit -m "Update motion baseline: slower menu"
   ```

5. Reviewers see the code change and the baseline change together. CI passes again.

Use this when your baseline can be captured reliably (ideally on Linux, like CI; see
[Baseline management](baseline-management.md)).

## Strategy B: compare against the base branch

No committed baseline: `motionpr run --against <ref>` (unreleased, after `0.6.0-alpha`) builds,
serves and captures the base branch in the same run, on the same machine, and compares it with
the pull request. Platform differences disappear because both captures come from the same runner.

```yaml title=".github/workflows/motionpr.yml (job steps)"
steps:
  - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
    with:
      fetch-depth: 0 # the base branch's history, for --against
  - uses: actions/setup-node@949feb2413d6458794dcd2491c4babbbce0c15c1 # v7.1.0
    with:
      node-version: 24
      cache: npm
  - run: npm ci
  - run: npx motionpr install --with-deps
  - run: npx motionpr run --ci --against "origin/$BASE_REF"
    env:
      BASE_REF: ${{ github.base_ref }}
```

`--against` checks the base commit out into a temporary git worktree, installs its dependencies
there (`npm ci` here, detected from the lockfile; see
[`against.install`](../configuration/web-server.md#the-base-commit---against)), starts the
configured `webServer` in it, captures it, then does the same for the checked-out pull request and
compares the two. It uses the pull request's config for both sides, so the pull request that adds
MotionPR can already compare, as long as the base branch builds and serves with that `webServer`.
The ref is passed through an environment variable rather than written into the command, as
GitHub recommends for values from the event. `github.base_ref` is set for `pull_request` events;
with the default `fetch-depth: 1` the base branch is not in the clone, and MotionPR says so
(_No commit "origin/main" in this repository_, with the fetch to run).

Use this when baselines would churn (fonts, platform noise) or when you do not want binary
baselines in the repository. It costs two captures and a second install per run. See
[`motionpr run`](../cli/run.md#against-a-branch) for what it needs and what it refuses.

### By hand

The same comparison without `--against`, for setups it does not cover (a base branch that needs
another build command, for example): capture each checkout into a directory of your choice with
`capture -o`, then compare the two directories (`compare` needs no config when both are given).

```yaml
- run: npm ci && npx motionpr capture -o "$RUNNER_TEMP/base-capture"
  working-directory: base
- run: npx motionpr capture -o "$RUNNER_TEMP/head-capture"
  working-directory: head
- run: npx motionpr compare --baseline "$RUNNER_TEMP/base-capture" --current "$RUNNER_TEMP/head-capture" --format markdown >> "$GITHUB_STEP_SUMMARY"
  working-directory: head
```

Here `base` and `head` are two `actions/checkout` steps (`ref: ${{ github.event.pull_request.base.sha }}`
and the default, each with its own `path`), and the base branch needs its own MotionPR config.

## What to run on

Motion is usually stable enough to run on every pull request. For large suites, filter by
scenario (`--scenario "checkout-*"`) or run MotionPR only when front-end files change
(`on.pull_request.paths`).
