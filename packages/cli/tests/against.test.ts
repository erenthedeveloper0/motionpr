/**
 * `motionpr run --against`: git refs, the temporary worktree and the base commit's install. These
 * run real git in temporary repositories (git is a prerequisite of the feature); the browser part
 * is in cli.integration.test.ts.
 */
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MotionprError, resolveConfig, resolvePaths } from "@motionpr/core";
import {
  assertUrlsFree,
  checkoutBase,
  detectInstall,
  runInstall,
  type BaseCheckout,
} from "../src/against.ts";
import type { LoadedConfig } from "../src/config/load.ts";
import { assertUsableRef, gitTopLevel, listWorktrees, resolveCommit } from "../src/runtime/git.ts";

let dir: string;

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "t",
      GIT_AUTHOR_EMAIL: "t@example.com",
      GIT_COMMITTER_NAME: "t",
      GIT_COMMITTER_EMAIL: "t@example.com",
    },
  }).trim();
}

async function repo(): Promise<string> {
  const root = join(dir, "repo");
  await mkdir(root, { recursive: true });
  git(root, "init", "-q", "-b", "main");
  git(root, "config", "commit.gpgsign", "false");
  return root;
}

async function commit(root: string, files: Record<string, string>, message: string) {
  for (const [name, content] of Object.entries(files)) {
    await mkdir(join(root, name, ".."), { recursive: true });
    await writeFile(join(root, name), content);
  }
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", message);
  return git(root, "rev-parse", "HEAD");
}

function loaded(rootDir: string, install: "auto" | false | string = false): LoadedConfig {
  const config = resolveConfig({
    baseURL: "http://127.0.0.1:1",
    webServer: { command: "node server.mjs", url: "http://127.0.0.1:1" },
    scenarios: [{ id: "x" }],
    against: { install },
  });
  return {
    config,
    file: join(rootDir, "motionpr.config.mjs"),
    rootDir,
    paths: resolvePaths(config, rootDir),
  };
}

async function rejection(promise: Promise<unknown>): Promise<MotionprError> {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(MotionprError);
  return error as MotionprError;
}

const opened: BaseCheckout[] = [];
beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), "motionpr-against-")));
});
afterEach(async () => {
  for (const checkout of opened.splice(0)) await checkout.remove();
  // On Windows a git process that is still exiting keeps the directory busy (EBUSY) for a moment;
  // rm retries those errors, as the worktree removal itself does.
  await rm(dir, { recursive: true, force: true, maxRetries: 5 });
});

describe("detectInstall", () => {
  it.each([
    ["pnpm-lock.yaml", "pnpm install --frozen-lockfile"],
    ["package-lock.json", "npm ci"],
    ["npm-shrinkwrap.json", "npm ci"],
    ["yarn.lock", "yarn install --frozen-lockfile"],
    ["bun.lock", "bun install --frozen-lockfile"],
    ["bun.lockb", "bun install --frozen-lockfile"],
  ])("runs the frozen install of %s where the lockfile is", async (file, command) => {
    await writeFile(join(dir, file), "");
    expect(await detectInstall(dir, dir)).toEqual({ command, cwd: dir });
  });

  it("tells Yarn 2+ (.yarnrc.yml) from Yarn 1", async () => {
    await writeFile(join(dir, "yarn.lock"), "");
    await writeFile(join(dir, ".yarnrc.yml"), "nodeLinker: node-modules\n");
    expect((await detectInstall(dir, dir))?.command).toBe("yarn install --immutable");
  });

  it("finds a workspace's lockfile above the config, and the nearest one first", async () => {
    const app = join(dir, "apps/web");
    await mkdir(app, { recursive: true });
    await writeFile(join(dir, "pnpm-lock.yaml"), "");
    expect(await detectInstall(app, dir)).toEqual({
      command: "pnpm install --frozen-lockfile",
      cwd: dir,
    });
    await writeFile(join(app, "package-lock.json"), "");
    expect(await detectInstall(app, dir)).toEqual({ command: "npm ci", cwd: app });
  });

  it("never looks above the repository, and finds nothing without a lockfile", async () => {
    const top = join(dir, "repo");
    await mkdir(join(top, "site"), { recursive: true });
    await writeFile(join(dir, "package-lock.json"), ""); // outside the repository
    expect(await detectInstall(join(top, "site"), top)).toBeNull();
    expect(await detectInstall(top, top)).toBeNull();
  });
});

describe("git refs", () => {
  it("resolves branches, tags, commits and expressions to full hashes", async () => {
    const root = await repo();
    const first = await commit(root, { "a.txt": "1" }, "one");
    git(root, "tag", "v1");
    const second = await commit(root, { "a.txt": "2" }, "two");
    expect(await resolveCommit(root, "main")).toBe(second);
    expect(await resolveCommit(root, "HEAD~1")).toBe(first);
    expect(await resolveCommit(root, "v1")).toBe(first);
    expect(await resolveCommit(root, first.slice(0, 8))).toBe(first);
  });

  it("names an unknown ref and suggests what to pass", async () => {
    const root = await repo();
    await commit(root, { "a.txt": "1" }, "one");
    const error = await rejection(resolveCommit(root, "no-such-branch"));
    expect(error.code).toBe("GIT_REF_NOT_FOUND");
    expect(error.message).toContain('"no-such-branch"');
    expect(error.hint).toContain("git branch -a");
  });

  it("explains a shallow clone, where the base was probably not fetched", async () => {
    const origin = await repo();
    await commit(origin, { "a.txt": "1" }, "one");
    await commit(origin, { "a.txt": "2" }, "two");
    const clone = join(dir, "clone");
    git(dir, "clone", "-q", "--depth=1", `file://${origin}`, clone);
    const error = await rejection(resolveCommit(clone, "HEAD~1"));
    expect(error.code).toBe("GIT_REF_NOT_FOUND");
    expect(error.hint).toContain("fetch-depth: 0");
  });

  it("refuses refs that git could read as options, before running git", async () => {
    for (const ref of ["--upload-pack=touch pwned", "-h", "", "  ", "main\nHEAD", "a\u0000b"]) {
      expect(() => assertUsableRef(ref), JSON.stringify(ref)).toThrow(MotionprError);
    }
    const root = await repo();
    await commit(root, { "a.txt": "1" }, "one");
    const error = await rejection(resolveCommit(root, "--output=pwned"));
    expect(error.code).toBe("GIT_REF_NOT_FOUND");
    expect(existsSync(join(root, "pwned"))).toBe(false);
  });

  it("says when the config is not in a git repository", async () => {
    const error = await rejection(gitTopLevel(dir));
    expect(error.code).toBe("GIT_FAILED");
    expect(error.message).toContain("not inside a git repository");
  });
});

describe("checkoutBase", () => {
  it("checks the commit out, not the working tree, in a worktree outside the repository", async () => {
    const root = await repo();
    const base = await commit(root, { "index.html": "<p>base</p>" }, "base");
    await writeFile(join(root, "index.html"), "<p>uncommitted</p>");
    const checkout = await checkoutBase(loaded(root), { ref: "main" });
    opened.push(checkout);
    expect(checkout.commit).toBe(base);
    expect(checkout.ref).toBe("main");
    expect(checkout.rootDir).toBe(checkout.worktree);
    expect(checkout.worktree.startsWith(root)).toBe(false);
    expect(await readFile(join(checkout.rootDir, "index.html"), "utf8")).toBe("<p>base</p>");
    expect(await readFile(join(root, "index.html"), "utf8")).toBe("<p>uncommitted</p>");
    expect(await listWorktrees(root)).toContain(checkout.worktree);
    expect(checkout.install).toBeNull();
  });

  it("maps a config in a subdirectory to the same subdirectory of the worktree", async () => {
    const root = await repo();
    await commit(root, { "apps/site/index.html": "<p>site</p>" }, "base");
    const checkout = await checkoutBase(loaded(join(root, "apps/site")), { ref: "HEAD" });
    opened.push(checkout);
    expect(checkout.rootDir).toBe(join(checkout.worktree, "apps/site"));
    expect(await readFile(join(checkout.rootDir, "index.html"), "utf8")).toBe("<p>site</p>");
  });

  it("runs the configured install in the worktree's copy of the config's directory", async () => {
    const root = await repo();
    await commit(root, { "site/index.html": "x" }, "base");
    const logged: string[] = [];
    const checkout = await checkoutBase(
      loaded(
        join(root, "site"),
        `node -e "require('fs').writeFileSync('installed.txt', process.cwd()); console.log('done installing')"`,
      ),
      { ref: "main", logger: { info: (m) => logged.push(m), output: (l) => logged.push(l) } },
    );
    opened.push(checkout);
    expect(await realpath(await readFile(join(checkout.rootDir, "installed.txt"), "utf8"))).toBe(
      await realpath(checkout.rootDir),
    );
    expect(existsSync(join(root, "site/installed.txt"))).toBe(false);
    expect(checkout.install?.cwd).toBe(checkout.rootDir);
    expect(logged.some((l) => l.startsWith("Checking out main ("))).toBe(true);
    expect(logged.some((l) => l.startsWith("Installing its dependencies: node -e"))).toBe(true);
    expect(logged).toContain("done installing");
  });

  it("installs nothing without a lockfile, and nothing with install: false", async () => {
    const root = await repo();
    await commit(root, { "package-lock.json": "{}" }, "base");
    const off = await checkoutBase(loaded(root, false), { ref: "main" });
    opened.push(off);
    expect(off.install).toBeNull();
    const bare = join(dir, "bare");
    await mkdir(bare);
    git(bare, "init", "-q", "-b", "main");
    git(bare, "config", "commit.gpgsign", "false");
    await commit(bare, { "index.html": "x" }, "base");
    const auto = await checkoutBase(loaded(bare, "auto"), { ref: "main" });
    opened.push(auto);
    expect(auto.install).toBeNull();
  });

  it("removes the worktree and shows the output when the install fails", async () => {
    const root = await repo();
    await commit(root, { "index.html": "x" }, "base");
    let worktree = "";
    const error = await rejection(
      checkoutBase(loaded(root, `node -e "console.log('resolving'); process.exit(3)"`), {
        ref: "main",
        onWorktree: () => {
          worktree = "registered";
        },
      }),
    );
    expect(error.code).toBe("INSTALL_FAILED");
    expect(error.message).toContain("exit code 3");
    expect(error.hint).toContain("resolving");
    expect(error.hint).toContain("against.install");
    expect(worktree).toBe("registered");
    expect(await listWorktrees(root)).toEqual([root]);
  });

  it("fails, and cleans up, when the project does not exist at the base commit", async () => {
    const root = await repo();
    await commit(root, { "README.md": "x" }, "base");
    await commit(root, { "web/index.html": "x" }, "add web");
    const error = await rejection(checkoutBase(loaded(join(root, "web")), { ref: "HEAD~1" }));
    expect(error.code).toBe("GIT_FAILED");
    expect(error.message).toContain("web does not exist at HEAD~1");
    expect(await listWorktrees(root)).toEqual([root]);
  });

  it("remove() deletes the worktree and git's record of it, and can be called again", async () => {
    const root = await repo();
    await commit(root, { "index.html": "x" }, "base");
    const checkout = await checkoutBase(loaded(root), { ref: "main" });
    await checkout.remove();
    await checkout.remove();
    expect(existsSync(checkout.worktree)).toBe(false);
    expect(await listWorktrees(root)).toEqual([root]);
  });

  it("removes git's record even when the worktree's directory is already gone", async () => {
    const root = await repo();
    await commit(root, { "index.html": "x" }, "base");
    const checkout = await checkoutBase(loaded(root), { ref: "main" });
    await rm(checkout.worktree, { recursive: true, force: true, maxRetries: 5 });
    await checkout.remove();
    expect(await listWorktrees(root)).toEqual([root]);
  });
});

describe("runInstall", () => {
  it("stops the command and everything it started when aborted", async () => {
    const controller = new AbortController();
    const started = Date.now();
    const pending = runInstall(
      { command: `node -e "setInterval(() => {}, 1000)"`, cwd: dir },
      { signal: controller.signal },
    );
    setTimeout(() => controller.abort(), 300);
    const error = await rejection(pending);
    expect(error.code).toBe("ABORTED");
    expect(Date.now() - started).toBeLessThan(10_000);
  });

  it("refuses to start after an abort", async () => {
    const controller = new AbortController();
    controller.abort();
    const error = await rejection(
      runInstall({ command: "node -e 0", cwd: dir }, { signal: controller.signal }),
    );
    expect(error.code).toBe("ABORTED");
  });
});

describe("assertUrlsFree", () => {
  let server: Server | null = null;
  afterEach(async () => {
    await new Promise<void>((done) => (server ? server.close(() => done()) : done()));
    server = null;
  });

  it("fails when something already answers on a server's URL, even with reuseExistingServer", async () => {
    server = createServer((_req, res) => res.end("up"));
    await new Promise<void>((done) => server!.listen(0, "127.0.0.1", () => done()));
    const { port } = server.address() as { port: number };
    const url = `http://127.0.0.1:${port}`;
    const error = await rejection(
      assertUrlsFree([
        {
          command: "x",
          url,
          reuseExistingServer: true,
          timeout: 1000,
          stdout: "ignore",
        },
      ]),
    );
    expect(error.code).toBe("WEB_SERVER_FAILED");
    expect(error.hint).toContain("cannot reuse a running server");
  });

  it("passes when nothing answers", async () => {
    await expect(
      assertUrlsFree([
        {
          command: "x",
          url: "http://127.0.0.1:9",
          reuseExistingServer: false,
          timeout: 1000,
          stdout: "ignore",
        },
      ]),
    ).resolves.toBeUndefined();
  });
});
