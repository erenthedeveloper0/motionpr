/**
 * The example projects (examples/), captured for real with the built CLI in the engine under
 * test (MOTIONPR_TEST_BROWSER): two runs of one build agree, and the change each README suggests
 * is found. Each run reads the example's own config through a wrapper in a temporary directory,
 * so captures and baselines go there and the committed baselines are never touched. The suggested
 * edit is made in the example itself and always undone. Requires `pnpm build` first.
 */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { TEST_BROWSER } from "../../packages/capture/tests/helpers/browser.ts";
import { EXAMPLE_PROJECTS } from "./example-projects.ts";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const BIN = join(ROOT, "packages/cli/dist/bin.js");

interface RunJson {
  browser: string;
  summary: {
    status: string;
    counts: { critical: number; warning: number; info: number; uncertain: number };
  };
  differences: { severity: string; title: string }[];
}

interface Result {
  code: number | null;
  stdout: string;
  /** stdout and stderr, for failure messages. */
  out: string;
}

function cli(args: string[], cwd: string): Promise<Result> {
  // Vitest sets NODE_ENV=test. The examples' servers inherit the environment, and a Vite build
  // with NODE_ENV set to anything but production bundles React's development build (StrictMode
  // then mounts every component twice): the examples must be built as their users build them.
  const { NODE_ENV: _vitest, ...env } = process.env;
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [BIN, ...args], {
      cwd,
      env: {
        ...env,
        NO_COLOR: "1",
        CI: "",
        GITHUB_ACTIONS: "",
        GITHUB_STEP_SUMMARY: "",
        MOTIONPR_BROWSER: TEST_BROWSER,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let out = "";
    child.stdout.on("data", (d: Buffer) => {
      stdout += d.toString();
      out += d.toString();
    });
    child.stderr.on("data", (d: Buffer) => (out += d.toString()));
    child.on("exit", (code) => resolve({ code, stdout, out }));
  });
}

function parseRun(result: Result): RunJson {
  return JSON.parse(result.stdout) as RunJson;
}

const temps: string[] = [];
afterAll(async () => {
  await Promise.all(temps.map((dir) => rm(dir, { recursive: true, force: true })));
});

describe(`example projects (${TEST_BROWSER})`, () => {
  it.each(EXAMPLE_PROJECTS)(
    "$name: two runs agree, and the README's change is found",
    async ({ name, tryIt, finds }) => {
      if (!existsSync(BIN)) throw new Error("Build the CLI first: pnpm build");
      const exampleDir = join(ROOT, "examples", name);
      const configFile = ["motionpr.config.ts", "motionpr.config.mjs"]
        .map((f) => join(exampleDir, f))
        .find((f) => existsSync(f))!;
      const work = await mkdtemp(join(tmpdir(), `motionpr-example-${name}-`));
      temps.push(work);
      // The example's config, with its server started from the example and never reused, and
      // MotionPR's data in the temporary directory (output paths are relative to the config).
      const wrapper = join(work, "motionpr.config.mjs");
      await writeFile(
        wrapper,
        `import base from ${JSON.stringify(configFile)};
export default {
  ...base,
  webServer: { ...base.webServer, cwd: ${JSON.stringify(exampleDir)}, reuseExistingServer: false },
};
`,
      );
      const run = (args: string[]) => cli([...args, "--config", wrapper], work);

      const first = await run(["run"]);
      expect(first.code, first.out).toBe(0);
      expect(first.out).toContain("baseline yet");
      const accept = await run(["baseline", "accept", "--yes"]);
      expect(accept.code, accept.out).toBe(0);

      // Two captures of one build: nothing that needs a review.
      const same = await run(["run", "--json"]);
      expect(same.code, same.out).toBe(0);
      const sameResult = parseRun(same);
      expect(sameResult.browser).toBe(TEST_BROWSER);
      expect(sameResult.summary.status).toBe("passed");
      expect(
        sameResult.differences.filter((d) => d.severity === "critical" || d.severity === "warning"),
      ).toEqual([]);

      // The README's suggested change, made in the example and always undone.
      const file = join(exampleDir, tryIt.file);
      const original = await readFile(file, "utf8");
      expect(original.split(tryIt.from)).toHaveLength(2);
      let changed: Result;
      try {
        await writeFile(file, original.replace(tryIt.from, tryIt.to));
        changed = await run(["run", "--json"]);
      } finally {
        await writeFile(file, original);
      }
      expect(changed.code, changed.out).toBe(1);
      const titles = parseRun(changed).differences.map((d) => d.title);
      for (const pattern of finds)
        expect(
          titles.some((t) => pattern.test(t)),
          `${pattern} in:\n${titles.join("\n")}`,
        ).toBe(true);
    },
    420_000,
  );
});
