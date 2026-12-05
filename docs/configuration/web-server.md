---
title: Web server
description: Let MotionPR start your app before capturing, wait for it, and stop it afterwards.
---

# Web server

```ts
webServer: {
  command: "npm run dev",
  url: "http://localhost:3000",
  reuseExistingServer: !process.env.CI,
},
```

| Option                | Default          | Description                                                                         |
| --------------------- | ---------------- | ----------------------------------------------------------------------------------- |
| `command`             | required         | Shell command, e.g. `"npm run dev"`                                                 |
| `url`                 | required         | Polled until it answers with 2xx, 3xx or 400–403                                    |
| `cwd`                 | config directory | Working directory of the command                                                    |
| `env`                 | —                | Extra environment variables                                                         |
| `reuseExistingServer` | `false`          | Use a server already answering on `url` instead of failing                          |
| `timeout`             | `60000`          | Startup timeout (ms)                                                                |
| `stdout`              | `"ignore"`       | `"pipe"` prints server output (with `--verbose`); output is always shown on failure |

`webServer` can also be an array: servers start in order (an API before the front end), and all of
them must become ready.

## Lifecycle

- If something already answers on `url` and `reuseExistingServer` is `false`, MotionPR stops with
  _Something is already serving …_ rather than start a second server on a busy port.
- If the command exits before `url` is ready, or `timeout` passes, the error includes the last lines
  of the server's output.
- Servers are stopped when MotionPR finishes, fails or is interrupted: the whole process tree gets
  SIGTERM, then SIGKILL after 5 s.
- `--no-web-server` skips starting servers for one run.
- The command has to keep running until MotionPR stops it. One that hands the server to a background
  process and exits fails with the server's last output. Astro 7 does this for `astro dev` and
  `astro preview` when it detects an AI coding agent in the environment; `--ignore-lock` keeps
  them in the foreground, as in the
  [Astro example](https://github.com/erenthedeveloper0/motionpr/tree/main/examples/astro-lenis).

## The base commit (`--against`)

`motionpr run --against <ref>` (unreleased, after `0.6.0-alpha`) starts the same servers in a
temporary git worktree of another commit, to build and serve it, before it starts them in the
current checkout ([`motionpr run`](../cli/run.md#against-a-branch)). `cwd` resolves from the
worktree's copy of the config file's directory, and the worktree needs the commit's dependencies
first:

```ts
import { defineConfig } from "@erenthedeveloper0/motionpr";

export default defineConfig({
  baseURL: "http://localhost:4173",
  webServer: { command: "npm run build && npm run preview", url: "http://localhost:4173" },
  against: { install: "npm ci --ignore-scripts" },
  scenarios: [{ id: "home", steps: [{ type: "capture", label: "loaded" }] }],
});
```

| Option            | Default  | Description                                                                                     |
| ----------------- | -------- | ----------------------------------------------------------------------------------------------- |
| `against.install` | `"auto"` | Installs the base commit's dependencies in the worktree before its servers start (values below) |

- `"auto"` looks for a lockfile from the config file's directory up to the repository's root and
  runs its frozen install where the lockfile is: `pnpm install --frozen-lockfile`
  (`pnpm-lock.yaml`), `npm ci` (`package-lock.json`, `npm-shrinkwrap.json`),
  `yarn install --immutable` (`yarn.lock` with `.yarnrc.yml`) or `yarn install --frozen-lockfile`
  (`yarn.lock`), `bun install --frozen-lockfile` (`bun.lock`, `bun.lockb`). Without a lockfile it
  installs nothing.
- A string is a shell command, run in the worktree's copy of the config file's directory.
- `false` installs nothing, for a site that needs no dependencies.

The base commit is built with its own dependencies, not the current checkout's, so a pull request
that upgrades an animation engine compares against the version it upgrades from. The install's
output is printed with `--verbose`, and its last lines when it fails (`INSTALL_FAILED`). Files git
does not track (`.env`, generated code) are not in the worktree, and submodules are not checked
out: make the install command create what the build needs.

## Production builds

Motion in development builds can differ from production (dev-only CSS, unminified engines,
React's double effects). For baselines that match what users get, capture a production build:

```ts
webServer: {
  command: "npm run build && npm run preview",
  url: "http://localhost:4173",
  timeout: 180_000,
},
```

The server inherits MotionPR's environment, `NODE_ENV` included, and a build reads it: when it is
set to anything but `production` (test runners such as Vitest set `NODE_ENV=test`), Vite bundles
React's development build. Unset it, or pass `env: { NODE_ENV: "production" }`.
