/**
 * `motionpr run --against <ref>`: the base commit, checked out into a temporary git worktree with
 * its own dependencies, so that the configured web servers can build and serve it there. The
 * current checkout's config is used for both sides; only the servers' working directory moves.
 */
import { spawn } from "node:child_process";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { MotionprError, pathExists, type ResolvedWebServer } from "@motionpr/core";
import { isUrlReady, stopProcessTree } from "@motionpr/capture";
import type { LoadedConfig } from "./config/load.ts";
import { addWorktree, gitTopLevel, removeWorktree, resolveCommit } from "./runtime/git.ts";

export interface InstallPlan {
  command: string;
  /** Directory the command runs in. */
  cwd: string;
}

export interface BaseCheckout {
  /** The ref as given: a branch, tag, commit or expression such as `HEAD~1`. */
  ref: string;
  /** The full commit hash the ref resolved to. */
  commit: string;
  /** The temporary worktree (outside the repository). */
  worktree: string;
  /** The config file's directory inside the worktree: where the web servers start. */
  rootDir: string;
  /** The install that ran in the worktree, or null when none did. */
  install: InstallPlan | null;
  /** Removes the worktree. Safe to call more than once. */
  remove(): Promise<void>;
}

export interface BaseCheckoutLogger {
  info(message: string): void;
  /** Output lines of the install command. */
  output?(line: string): void;
}

export interface CheckoutBaseOptions {
  ref: string;
  signal?: AbortSignal;
  logger?: BaseCheckoutLogger;
  /** Called as soon as the worktree exists, with its remover (register it for Ctrl+C). */
  onWorktree?: (remove: () => Promise<void>) => void;
}

/** Frozen installs by lockfile, in the order a directory is checked. */
const LOCKFILES: readonly { file: string; command: (dir: string) => Promise<string> }[] = [
  { file: "pnpm-lock.yaml", command: async () => "pnpm install --frozen-lockfile" },
  { file: "package-lock.json", command: async () => "npm ci" },
  { file: "npm-shrinkwrap.json", command: async () => "npm ci" },
  {
    file: "yarn.lock",
    // Yarn 2+ projects carry .yarnrc.yml; Yarn 1 spells the frozen install differently.
    command: async (dir) =>
      (await pathExists(join(dir, ".yarnrc.yml")))
        ? "yarn install --immutable"
        : "yarn install --frozen-lockfile",
  },
  { file: "bun.lock", command: async () => "bun install --frozen-lockfile" },
  { file: "bun.lockb", command: async () => "bun install --frozen-lockfile" },
];

/**
 * The frozen install for the lockfile nearest `dir`, looking upwards no further than `top` (a
 * workspace keeps its lockfile at its root). Null when there is no lockfile.
 */
export async function detectInstall(dir: string, top: string): Promise<InstallPlan | null> {
  let current = resolve(dir);
  const stop = resolve(top);
  for (;;) {
    for (const lock of LOCKFILES) {
      if (await pathExists(join(current, lock.file)))
        return { command: await lock.command(current), cwd: current };
    }
    if (current === stop || !isInside(stop, current)) return null;
    const parent = dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

function isInside(parent: string, child: string): boolean {
  const rel = relative(parent, child);
  // Across Windows drives `relative` returns an absolute path.
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

/**
 * Runs a shell command (the user's own, like `webServer.command`) to completion. Output is kept
 * for the error; Ctrl+C stops the command and everything it started.
 */
export async function runInstall(
  plan: InstallPlan,
  options: { signal?: AbortSignal; onOutput?: (line: string) => void } = {},
): Promise<void> {
  if (options.signal?.aborted) throw new MotionprError("ABORTED", "Aborted before the install.");
  const lines: string[] = [];
  const child = spawn(plan.command, {
    cwd: plan.cwd,
    env: process.env,
    shell: true,
    detached: process.platform !== "win32",
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  const onData = (data: Buffer) => {
    for (const line of data.toString().split(/\r?\n/)) {
      if (!line) continue;
      lines.push(line);
      if (lines.length > 40) lines.shift();
      options.onOutput?.(line);
    }
  };
  child.stdout?.on("data", onData);
  child.stderr?.on("data", onData);
  const onAbort = () => void stopProcessTree(child);
  options.signal?.addEventListener("abort", onAbort, { once: true });
  try {
    const outcome = await new Promise<{ code: number | null; signal: string | null }>(
      (done, fail) => {
        child.once("error", fail);
        child.once("close", (code, signal) => done({ code, signal }));
      },
    );
    if (options.signal?.aborted) throw new MotionprError("ABORTED", "Aborted during the install.");
    if (outcome.code !== 0) {
      throw new MotionprError(
        "INSTALL_FAILED",
        `Installing the base commit's dependencies failed (${outcome.signal ? `signal ${outcome.signal}` : `exit code ${outcome.code}`}).`,
        {
          hint: `Command: ${plan.command} (in ${plan.cwd})\nSet against.install to the command that installs this project, or false when the web server needs none.\n--- last output ---\n${lines.join("\n") || "(no output)"}`,
        },
      );
    }
  } catch (error) {
    if (error instanceof MotionprError) throw error;
    throw new MotionprError("INSTALL_FAILED", `Could not run \`${plan.command}\`.`, {
      hint: error instanceof Error ? error.message : String(error),
      cause: error,
    });
  } finally {
    options.signal?.removeEventListener("abort", onAbort);
  }
}

/**
 * Fails when something already answers on a server's URL. The base and the current version are
 * served on the same URL one after the other, so a server that is already running would answer
 * for both of them: `reuseExistingServer` cannot apply.
 */
export async function assertUrlsFree(servers: readonly ResolvedWebServer[]): Promise<void> {
  for (const server of servers) {
    if (await isUrlReady(server.url)) {
      throw new MotionprError("WEB_SERVER_FAILED", `Something is already serving ${server.url}.`, {
        hint: "--against starts the base commit's server and then the current one on that URL itself, so it cannot reuse a running server. Stop it and run again.",
      });
    }
  }
}

/**
 * Checks `ref` out into a temporary worktree and installs its dependencies there. On any failure
 * the worktree is removed before the error is thrown.
 */
export async function checkoutBase(
  loaded: LoadedConfig,
  options: CheckoutBaseOptions,
): Promise<BaseCheckout> {
  const top = await gitTopLevel(loaded.rootDir);
  const commit = await resolveCommit(top, options.ref);
  const rootDir = await realpath(loaded.rootDir);
  const within = relative(top, rootDir);
  const parent = await realpath(await mkdtemp(join(tmpdir(), "motionpr-base-")));
  const worktree = join(parent, "worktree");
  let removed = false;
  const remove = async () => {
    if (removed) return;
    removed = true;
    await removeWorktree(top, worktree);
    await rm(parent, { recursive: true, force: true, maxRetries: 3 }).catch(() => undefined);
  };
  options.logger?.info(
    `Checking out ${options.ref} (${commit.slice(0, 7)}) in a temporary worktree`,
  );
  try {
    await addWorktree(top, worktree, commit);
    options.onWorktree?.(remove);
    const baseRoot = join(worktree, within);
    if (!(await pathExists(baseRoot))) {
      throw new MotionprError(
        "GIT_FAILED",
        `${within || "The project"} does not exist at ${options.ref} (${commit.slice(0, 7)}).`,
        { hint: "The base commit must contain the app the config's web servers build and serve." },
      );
    }
    const setting = loaded.config.against.install;
    const install =
      setting === false
        ? null
        : setting === "auto"
          ? await detectInstall(baseRoot, worktree)
          : { command: setting, cwd: baseRoot };
    if (install) {
      options.logger?.info(`Installing its dependencies: ${install.command}`);
      await runInstall(install, {
        ...(options.signal ? { signal: options.signal } : {}),
        ...(options.logger?.output ? { onOutput: options.logger.output } : {}),
      });
    }
    return { ref: options.ref, commit, worktree, rootDir: baseRoot, install, remove };
  } catch (error) {
    await remove();
    throw error;
  }
}
