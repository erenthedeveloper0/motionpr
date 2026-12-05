/**
 * The few git operations `motionpr run --against` needs. git runs without a shell, so a ref or
 * a path is only ever an argument, never interpreted; refs that look like options are refused
 * before git sees them.
 */
import { execFile } from "node:child_process";
import { realpath, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { MotionprError } from "@motionpr/core";

interface GitFailure {
  code?: string | number;
  stderr?: string;
}

function git(args: string[], cwd: string, timeoutMs = 120_000): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      "git",
      args,
      { cwd, timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024, windowsHide: true },
      (error, stdout, stderr) => {
        if (!error) return resolve(stdout);
        const failure = error as Error & GitFailure;
        if (failure.code === "ENOENT") {
          return reject(
            new MotionprError("GIT_FAILED", "git is not installed or not on the PATH.", {
              hint: "--against checks the base commit out with git. Install git, or compare against a committed baseline instead.",
              cause: error,
            }),
          );
        }
        failure.stderr = stderr;
        reject(failure);
      },
    );
  });
}

function stderrOf(error: unknown): string {
  const text = (error as GitFailure).stderr ?? (error instanceof Error ? error.message : "");
  return String(text).trim();
}

/** The top-level directory of the repository `dir` is in, with symbolic links resolved. */
export async function gitTopLevel(dir: string): Promise<string> {
  try {
    return await realpath((await git(["rev-parse", "--show-toplevel"], dir)).trim());
  } catch (error) {
    if (error instanceof MotionprError) throw error;
    throw new MotionprError("GIT_FAILED", `${dir} is not inside a git repository.`, {
      hint: "--against compares with another commit of the repository the config file is in. Without git, compare two captures with `motionpr compare` instead.",
      cause: error,
    });
  }
}

/**
 * Refuses refs git could read as an option or that cannot be a ref at all. git's own rules
 * (`git check-ref-format`) are applied by `rev-parse` itself.
 */
export function assertUsableRef(ref: string): void {
  // eslint-disable-next-line no-control-regex
  if (!ref.trim() || ref.startsWith("-") || /[\u0000-\u001f\u007f]/.test(ref)) {
    throw new MotionprError("GIT_REF_NOT_FOUND", `"${ref}" is not a git ref.`, {
      hint: "Pass a branch, tag or commit: --against main, --against origin/main, --against v1.2.0, --against HEAD~1.",
    });
  }
}

/** Resolves a branch, tag, commit or expression (`HEAD~1`) to a full commit hash. */
export async function resolveCommit(top: string, ref: string): Promise<string> {
  assertUsableRef(ref);
  try {
    return (
      await git(["rev-parse", "--verify", "--quiet", "--end-of-options", `${ref}^{commit}`], top)
    ).trim();
  } catch (error) {
    if (error instanceof MotionprError) throw error;
    const shallow = await git(["rev-parse", "--is-shallow-repository"], top)
      .then((out) => out.trim() === "true")
      .catch(() => false);
    throw new MotionprError("GIT_REF_NOT_FOUND", `No commit "${ref}" in this repository.`, {
      hint: shallow
        ? `This clone is shallow, so the base commit may not have been fetched. Fetch it (git fetch --no-tags --depth=1 origin ${ref.replace(/^origin\//, "")}), or in GitHub Actions check out with fetch-depth: 0.`
        : "Pass a branch, tag or commit this clone has (git branch -a lists branches). A remote branch may need a fetch first.",
      cause: error,
    });
  }
}

/** Checks `commit` out, detached, into the new directory `dir` (which must not exist yet). */
export async function addWorktree(top: string, dir: string, commit: string): Promise<void> {
  try {
    await git(["worktree", "add", "--detach", "--quiet", "--end-of-options", dir, commit], top);
  } catch (error) {
    if (error instanceof MotionprError) throw error;
    throw new MotionprError(
      "GIT_FAILED",
      `Could not check ${commit.slice(0, 12)} out into a temporary worktree.`,
      { hint: stderrOf(error) || undefined, cause: error },
    );
  }
}

/**
 * Removes a worktree made by {@link addWorktree}: its directory and git's record of it. When git
 * cannot (the directory is already gone, or a file in it is locked), the directory is deleted
 * and git drops records of worktrees whose directories no longer exist.
 */
export async function removeWorktree(top: string, dir: string): Promise<void> {
  try {
    await git(["worktree", "remove", "--force", "--force", "--end-of-options", dir], top);
    return;
  } catch {
    // fall through
  }
  await rm(dir, { recursive: true, force: true, maxRetries: 3 }).catch(() => undefined);
  await git(["worktree", "prune"], top).catch(() => undefined);
}

/** Directories git lists as worktrees of the repository (the main one included). */
export async function listWorktrees(top: string): Promise<string[]> {
  const out = await git(["worktree", "list", "--porcelain"], top);
  return (
    out
      .split("\n")
      .filter((line) => line.startsWith("worktree "))
      // git prints `/` on Windows too; resolve() gives the platform's separators.
      .map((line) => resolve(line.slice("worktree ".length)))
  );
}
