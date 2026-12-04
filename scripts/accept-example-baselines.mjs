// Approves the example projects' baselines from captures the Examples workflow made
// (.github/workflows/examples.yml). That is the only place they may come from: a baseline holds
// screenshots, fonts render differently on every platform, and CI compares on Linux.
//
//   pnpm examples:accept <dir>
//
// <dir> holds the run's `example-<name>-capture` artifacts, each unzipped into a folder of that
// name (`gh run download <run-id> --pattern 'example-*-capture'` lays them out this way). Every
// example needs its artifact, with one capture per engine, made on Linux in CI by the MotionPR
// version of this checkout; otherwise nothing is approved. Run `pnpm build` first.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const bin = join(root, "packages/cli/dist/bin.js");
const CONFIGS = ["motionpr.config.ts", "motionpr.config.mts", "motionpr.config.mjs"];
const ENGINES = ["chromium", "firefox", "webkit"];

const source = process.argv[2];
if (!source || source.startsWith("-")) {
  console.error("Usage: pnpm examples:accept <dir with the example-<name>-capture artifacts>");
  process.exit(2);
}
const artifacts = resolve(source);
if (!existsSync(bin)) {
  console.error("Build the CLI first: pnpm build");
  process.exit(2);
}
const version = JSON.parse(await readFile(join(root, "packages/cli/package.json"), "utf8")).version;

const subdirs = async (dir) =>
  existsSync(dir)
    ? (await readdir(dir, { withFileTypes: true }))
        .filter((e) => e.isDirectory())
        .map((e) => e.name)
    : [];

const examples = [];
for (const name of await subdirs(join(root, "examples"))) {
  if (CONFIGS.some((file) => existsSync(join(root, "examples", name, file)))) examples.push(name);
}

const problems = [];
const accepts = [];
for (const name of examples) {
  const artifact = join(artifacts, `example-${name}-capture`);
  const engines = (await subdirs(artifact)).filter((e) => ENGINES.includes(e));
  if (!engines.length) {
    problems.push(`${name}: no capture in ${artifact}`);
    continue;
  }
  for (const engine of engines) {
    const ids = [];
    for (const id of await subdirs(join(artifact, engine)))
      if (existsSync(join(artifact, engine, id, "capture.json"))) ids.push(id);
    if (ids.length !== 1) {
      problems.push(`${name} (${engine}): expected one capture, found ${ids.length}`);
      continue;
    }
    const dir = join(artifact, engine, ids[0]);
    const capture = JSON.parse(await readFile(join(dir, "capture.json"), "utf8"));
    const env = capture.environment ?? {};
    if (env.platform !== "linux" || env.ci !== true)
      problems.push(
        `${name} (${engine}): captured on ${env.platform ?? "an unknown platform"}${env.ci ? " in CI" : " outside CI"}; baselines come from the Examples workflow (Linux)`,
      );
    else if (env.browser?.name !== engine)
      problems.push(`${name} (${engine}): the capture was made with ${env.browser?.name}`);
    else if (capture.motionprVersion !== version)
      problems.push(
        `${name} (${engine}): captured by MotionPR ${capture.motionprVersion}, this checkout is ${version}; download the artifacts of a run on the current commit`,
      );
    else accepts.push({ name, engine, dir });
  }
}

if (problems.length) {
  console.error(`Nothing approved:\n${problems.map((p) => `  - ${p}`).join("\n")}`);
  process.exit(1);
}
for (const { name, engine, dir } of accepts) {
  console.log(`\n${name} (${engine})`);
  const result = spawnSync(process.execPath, [bin, "baseline", "accept", "--from", dir, "--yes"], {
    cwd: join(root, "examples", name),
    stdio: "inherit",
  });
  if (result.status !== 0) process.exit(result.status ?? 1);
}
console.log("\nReview, then commit: git add examples/*/.motionpr/baseline");
