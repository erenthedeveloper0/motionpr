/**
 * End-to-end CLI tests: spawn the built binary (packages/cli/dist/bin.js) in temporary
 * projects and check behaviour and the exit-code contract. Requires `pnpm build` first.
 */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DEFAULT_ENGINE_RUN, TEST_BROWSER } from "../../capture/tests/helpers/browser.ts";
import { readApng } from "../../report/tests/apng-reader.ts";

const BIN = fileURLToPath(new URL("../dist/bin.js", import.meta.url));
const ROOT = fileURLToPath(new URL("../../..", import.meta.url));

interface Result {
  code: number | null;
  stdout: string;
  stderr: string;
}

/** Runs the CLI with the engine under test (MOTIONPR_TEST_BROWSER) as its default browser. */
function cli(args: string[], cwd: string, env: Record<string, string> = {}): Promise<Result> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [BIN, ...args], {
      cwd,
      env: {
        ...process.env,
        NO_COLOR: "1",
        CI: "",
        GITHUB_ACTIONS: "",
        GITHUB_STEP_SUMMARY: "",
        MOTIONPR_BROWSER: TEST_BROWSER,
        ...env,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d: Buffer) => (stdout += d.toString()));
    child.stderr.on("data", (d: Buffer) => (stderr += d.toString()));
    child.on("exit", (code) => resolve({ code, stdout, stderr }));
  });
}

const PAGE = (duration: number) => `<!doctype html><html><head><meta charset="utf-8"><style>
body{margin:0;background:#fff}
.panel{position:absolute;left:0;top:0;width:200px;height:200px;background:#222;transform:translateX(-100%);transition:transform ${duration}ms cubic-bezier(.16,1,.3,1)}
.open .panel{transform:none}
button{position:absolute;right:20px;top:20px}
</style></head><body>
<button data-testid="toggle" onclick="document.body.classList.toggle('open')">Toggle</button>
<div class="panel" data-testid="panel"></div>
</body></html>`;

const SERVER = `import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
createServer(async (_req, res) => {
  res.writeHead(200, { "content-type": "text/html" }).end(await readFile(new URL("./index.html", import.meta.url)));
}).listen(Number(process.env.PORT));
`;

let dir: string;
let port: number;

beforeAll(async () => {
  if (!existsSync(BIN)) throw new Error("Build the CLI first: pnpm build");
  dir = await mkdtemp(join(tmpdir(), "motionpr-cli-"));
  port = 43000 + Math.floor(Math.random() * 2000);
  await writeFile(
    join(dir, "package.json"),
    JSON.stringify({ name: "cli-fixture", type: "module", scripts: { dev: "node server.mjs" } }),
  );
  await writeFile(join(dir, "server.mjs"), SERVER);
  await writeFile(join(dir, "index.html"), PAGE(300));
  // The config imports the package like a user's would; link the workspace package (a junction:
  // on Windows it needs no symlink privilege; other systems ignore the type).
  await mkdir(join(dir, "node_modules/@erenthedeveloper0"), { recursive: true });
  const { symlink } = await import("node:fs/promises");
  await symlink(
    join(ROOT, "packages/cli"),
    join(dir, "node_modules/@erenthedeveloper0/motionpr"),
    "junction",
  );
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe(`motionpr CLI (${TEST_BROWSER})`, () => {
  it("prints its version and rejects unknown commands with exit 2", async () => {
    const v = await cli(["--version"], dir);
    expect(v.code).toBe(0);
    expect(v.stdout.trim()).toMatch(/^\d+\.\d+\.\d+/);
    expect((await cli(["frobnicate"], dir)).code).toBe(2);
    // Regression: usage errors on subcommands exited 1 ("regression found").
    expect((await cli(["capture", "--frobnicate"], dir)).code).toBe(2);
    expect((await cli(["baseline", "accept", "--nope"], dir)).code).toBe(2);
    expect((await cli(["compare", "--help"], dir)).code).toBe(0);
  });

  it("init --yes writes a valid commented config without overwriting", async () => {
    const r = await cli(
      ["init", "--yes", "--base-url", `http://127.0.0.1:${port}`, "--command", "npm run dev"],
      dir,
    );
    expect(r.code).toBe(0);
    const config = await readFile(join(dir, "motionpr.config.mjs"), "utf8");
    expect(config).toContain('import { defineConfig } from "@erenthedeveloper0/motionpr"');
    expect(config).toContain(`url: "http://127.0.0.1:${port}"`);
    expect(await readFile(join(dir, ".motionpr/.gitignore"), "utf8")).toContain("captures/");
    const again = await cli(["init", "--yes"], dir);
    expect(again.code).toBe(0);
    expect(again.stderr).toContain("already exists");
  });

  it("doctor --json reports a healthy environment", async () => {
    const r = await cli(["doctor", "--json"], dir);
    const report = JSON.parse(r.stdout) as {
      ok: boolean;
      checks: { name: string; status: string }[];
    };
    expect(r.code).toBe(0);
    expect(report.ok).toBe(true);
    expect(report.checks.find((c) => c.name === "Config")!.status).toBe("ok");
    const label = { chromium: "Chromium", firefox: "Firefox", webkit: "WebKit" }[TEST_BROWSER];
    expect(report.checks.find((c) => c.name === `${label} launch`)!.status).toBe("ok");
    expect(report.checks.find((c) => c.name === `${label} binary`)!.status).toBe("ok");
  });

  it("runs the full journey: no baseline → accept → unchanged → regression", async () => {
    const config = (await readFile(join(dir, "motionpr.config.mjs"), "utf8")).replace(
      /scenarios: \[[\s\S]*?\n {2}\],/,
      `scenarios: [{ id: "panel", path: "/", steps: [{ type: "click", selector: "[data-testid=toggle]" }, { type: "capture", label: "open" }] }],`,
    );
    await writeFile(join(dir, "motionpr.config.mjs"), config);
    const env = { PORT: String(port) };

    const first = await cli(["run"], dir, env);
    expect(first.code, first.stderr).toBe(0);
    expect(first.stderr).toMatch(/No approved (Chromium|Firefox|WebKit) baseline yet/);
    expect(existsSync(join(dir, `.motionpr/report/${TEST_BROWSER}/index.html`))).toBe(true);
    expect(existsSync(join(dir, ".motionpr/report/index.html"))).toBe(true);
    expect(existsSync(join(dir, `.motionpr/captures/${TEST_BROWSER}/LATEST`))).toBe(true);

    const ci = await cli(["run", "--ci"], dir, env);
    expect(ci.code).toBe(2);

    expect((await cli(["baseline", "accept"], dir)).code).toBe(0);
    expect(existsSync(join(dir, `.motionpr/baseline/${TEST_BROWSER}/capture.json`))).toBe(true);
    const baseline = JSON.parse(
      await readFile(join(dir, `.motionpr/baseline/${TEST_BROWSER}/capture.json`), "utf8"),
    ) as { environment: { browser: { name: string; version: string } } };
    expect(baseline.environment.browser.name).toBe(TEST_BROWSER);

    const same = await cli(["run", "--json"], dir, env);
    expect(same.code, same.stderr).toBe(0);
    const sameResult = JSON.parse(same.stdout) as {
      browser: string;
      summary: { status: string; counts: { critical: number; warning: number } };
    };
    expect(sameResult.browser).toBe(TEST_BROWSER);
    expect(sameResult.summary.status).toBe("passed");
    expect(sameResult.summary.counts.critical + sameResult.summary.counts.warning).toBe(0);

    await writeFile(join(dir, "index.html"), PAGE(650));
    const summaryFile = join(dir, "summary.md");
    const changed = await cli(["run"], dir, { ...env, GITHUB_STEP_SUMMARY: summaryFile });
    expect(changed.code).toBe(1);
    expect(changed.stderr).toContain("Duration 300ms → 650ms");
    expect(await readFile(summaryFile, "utf8")).toContain("motion regression detected");

    const lenient = await cli(["compare", "--threshold", "never", "--no-report"], dir);
    expect(lenient.code).toBe(0);

    const json = await cli(["compare", "--format", "json", "--no-report"], dir);
    expect(json.code).toBe(1);
    const result = JSON.parse(json.stdout) as { kind: string; differences: { title: string }[] };
    expect(result.kind).toBe("motionpr-comparison");
    expect(result.differences[0]!.title).toContain("Duration 300ms → 650ms");

    const md = await cli(["compare", "--format", "markdown", "--no-report"], dir);
    expect(md.stdout).toContain("| Result | Critical |");
  }, 180_000);

  it("never replaces a baseline non-interactively without --yes", async () => {
    const r = await cli(["baseline", "accept"], dir);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain(`Refusing to replace the approved ${TEST_BROWSER} baseline`);
    const yes = await cli(["baseline", "accept", "--yes"], dir);
    expect(yes.code).toBe(0);
  });

  it("reports invalid configs with issue paths and exit 2", async () => {
    const bad = join(dir, "bad");
    await mkdir(bad, { recursive: true });
    await writeFile(
      join(bad, "motionpr.config.mjs"),
      `export default { baseURL: "ftp://x", scenarios: [{ id: "a b", steps: [{ type: "click" }] }] };`,
    );
    const r = await cli(["capture", "--json"], bad);
    expect(r.code).toBe(2);
    const error = JSON.parse(r.stdout) as { error: { code: string; issues: { path: string }[] } };
    expect(error.error.code).toBe("CONFIG_INVALID");
    expect(error.error.issues.map((i) => i.path)).toEqual(
      expect.arrayContaining(["baseURL", "scenarios[0].id", "scenarios[0].steps[0].selector"]),
    );
  });

  it("explains a missing config", async () => {
    const empty = await mkdtemp(join(tmpdir(), "motionpr-empty-"));
    const r = await cli(["run"], empty);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain("npx motionpr init");
    await rm(empty, { recursive: true, force: true });
  });
});

describe(`motionpr adapter check (${TEST_BROWSER})`, () => {
  // A small tween engine with a protocol 2 adapter; ?bug=<name> breaks one rule.
  const TOY = join(ROOT, "packages/capture/tests/fixtures/toy-adapter.html");

  it("passes a conforming adapter with exit 0, without a config", async () => {
    const r = await cli(["adapter", "check", TOY, "--timeout", "5000"], dir);
    expect(r.code, r.stderr).toBe(0);
    // Human output goes to stderr; stdout is kept for --json.
    expect(r.stderr).toContain("toy  protocol 2 · engine 1.0.0 (tested >=1.0.0 <2.0.0)");
    expect(r.stderr).toMatch(/replay-restores\s+2 animations at rest/);
    expect(r.stderr).toContain("Conforms to adapter protocol 2");
  });

  it("exits 1 when a check fails, with the report as JSON", async () => {
    const r = await cli(
      ["adapter", "check", `${TOY}?bug=no-restore`, "--json", "--timeout", "4000"],
      dir,
    );
    expect(r.code, r.stderr).toBe(1);
    const report = JSON.parse(r.stdout) as {
      passed: boolean;
      browser: string;
      checks: { id: string; status: string; details: string[] }[];
    };
    expect(report.passed).toBe(false);
    expect(report.browser).toBe(TEST_BROWSER);
    expect(report.checks.filter((c) => c.status === "fail").map((c) => c.id)).toEqual([
      "replay-restores",
    ]);
  });

  it("exits 2 when the page does not exist", async () => {
    const r = await cli(["adapter", "check", join(dir, "nope.html")], dir);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain("No page at");
  });
});

describe("motionpr run with GSAP, Anime.js and Lenis in one app", () => {
  it("captures, compares and reports records from all three engines", async () => {
    const { serveDemo } = await import("../src/demo/server.ts");
    const server = await serveDemo(join(ROOT, "fixtures/demo-app/dist"));
    const project = await mkdtemp(join(tmpdir(), "motionpr-engines-"));
    try {
      await writeFile(
        join(project, "package.json"),
        JSON.stringify({ name: "engines", type: "module" }),
      );
      await mkdir(join(project, "node_modules/@erenthedeveloper0"), { recursive: true });
      const { symlink } = await import("node:fs/promises");
      await symlink(
        join(ROOT, "packages/cli"),
        join(project, "node_modules/@erenthedeveloper0/motionpr"),
        "junction",
      );
      await writeFile(
        join(project, "motionpr.config.mjs"),
        `import { defineConfig } from "@erenthedeveloper0/motionpr";
export default defineConfig({
  baseURL: process.env.APP_URL,
  browser: { viewport: { width: 1280, height: 800 } },
  capture: { waitForNetworkIdle: false, frames: { enabled: true, fps: 12, maxFrames: 16 } },
  adapters: [
    { name: "gsap", required: true },
    { name: "animejs", required: true },
    { name: "lenis", required: true },
  ],
  scenarios: [
    { id: "gsap-intro", steps: [{ type: "click", selector: "[data-testid=play-intro]" }, { type: "capture", label: "played" }] },
    { id: "anime-services", steps: [
      { type: "scrollIntoView", selector: "[data-testid=services]", block: "start" },
      { type: "waitForAnimations" },
      { type: "click", selector: "[data-testid=reveal-services]" },
      { type: "capture", label: "revealed" },
    ] },
    { id: "lenis-journal", steps: [
      { type: "scrollTo", target: "[data-testid=journal]" },
      { type: "waitForScrollSettled" },
      { type: "capture", label: "scrolled" },
    ] },
  ],
});
`,
      );
      const first = await cli(["run"], project, { APP_URL: `${server.url}/baseline/` });
      expect(first.code, first.stderr).toBe(0);
      const accepted = await cli(["baseline", "accept", "--yes"], project, {
        APP_URL: `${server.url}/baseline/`,
      });
      expect(accepted.code, accepted.stderr + accepted.stdout).toBe(0);
      const same = await cli(["run", "--json"], project, { APP_URL: `${server.url}/baseline/` });
      expect(same.code, same.stderr + same.stdout.slice(0, 2000)).toBe(0);
      const unchanged = JSON.parse(same.stdout) as {
        differences: { severity: string; title: string }[];
      };
      expect(
        unchanged.differences.filter((d) => d.severity !== "info").map((d) => d.title),
      ).toEqual([]);

      const changed = await cli(["run", "--json", "--threshold", "warning"], project, {
        APP_URL: `${server.url}/candidate/`,
      });
      expect(changed.code, changed.stderr).toBe(1);
      const result = JSON.parse(changed.stdout) as {
        differences: { source: string | null; category: string; title: string }[];
        report: string;
      };
      const sources = new Set(result.differences.map((d) => d.source));
      expect([...sources]).toEqual(expect.arrayContaining(["gsap", "animejs", "lenis"]));
      expect(result.differences.some((d) => d.category === "scroll")).toBe(true);

      // The report embeds the real records of every engine.
      const html = await readFile(result.report, "utf8");
      for (const marker of [
        '"source":"animejs"',
        '"source":"gsap"',
        '"source":"lenis"',
        '"scrollMotion":[{',
      ]) {
        expect(html, marker).toContain(marker);
      }
      const capture = JSON.parse(
        await readFile(join(project, `.motionpr/baseline/${TEST_BROWSER}/capture.json`), "utf8"),
      ) as { scenarios: { adapters: { id: string; status: string }[] }[] };
      for (const scenario of capture.scenarios)
        expect(scenario.adapters.map((a) => `${a.id}:${a.status}`).sort()).toEqual([
          "animejs:active",
          "gsap:active",
          "lenis:active",
        ]);
    } finally {
      await server.close();
      await rm(project, { recursive: true, force: true });
    }
  }, 180_000);
});

/** A project whose page and server live in a temporary directory (see PAGE and SERVER). */
async function pageProject(prefix: string, steps: unknown[] = DEFAULT_STEPS, extra = "") {
  const project = await mkdtemp(join(tmpdir(), prefix));
  const projectPort = 45000 + Math.floor(Math.random() * 3000);
  await writeFile(join(project, "package.json"), JSON.stringify({ name: prefix, type: "module" }));
  await writeFile(join(project, "server.mjs"), SERVER);
  await writeFile(join(project, "index.html"), PAGE(300));
  await mkdir(join(project, "node_modules/@erenthedeveloper0"), { recursive: true });
  const { symlink } = await import("node:fs/promises");
  await symlink(
    join(ROOT, "packages/cli"),
    join(project, "node_modules/@erenthedeveloper0/motionpr"),
    "junction",
  );
  const url = `http://127.0.0.1:${projectPort}`;
  await writeFile(
    join(project, "motionpr.config.mjs"),
    `import { defineConfig } from "@erenthedeveloper0/motionpr";
export default defineConfig({
  baseURL: ${JSON.stringify(url)},
  webServer: { command: "node server.mjs", url: ${JSON.stringify(url)}, env: { PORT: "${projectPort}" } },
  browser: { viewport: { width: 800, height: 500 } },
  capture: { waitForNetworkIdle: false },
  scenarios: [{ id: "panel", steps: ${JSON.stringify(steps)} }],${extra}
});
`,
  );
  return project;
}
const DEFAULT_STEPS: unknown[] = [
  { type: "click", selector: "[data-testid=toggle]" },
  { type: "capture", label: "open" },
];

describe(`browser selection, installation and failures (${TEST_BROWSER})`, () => {
  let project: string;
  beforeAll(async () => {
    project = await pageProject("motionpr-select-");
  });
  afterAll(async () => {
    await rm(project, { recursive: true, force: true });
  });

  it("rejects unknown browser names with exit 2 before doing anything", async () => {
    for (const args of [
      ["run", "--browser", "safari"],
      ["capture", "--browser", "chromium,edge"],
      ["compare", "--browser", "ie"],
      ["baseline", "accept", "--browser", "netscape"],
      ["install", "opera"],
      ["compare", "--against", "opera"],
    ]) {
      const r = await cli(args, project);
      expect(r.code, args.join(" ")).toBe(2);
      expect(r.stderr, args.join(" ")).toMatch(/Unknown browser "(safari|edge|ie|netscape|opera)"/);
    }
    const env = await cli(["run"], project, { MOTIONPR_BROWSER: "lynx" });
    expect(env.code).toBe(2);
    expect(env.stderr).toContain('Unknown browser "lynx"');
    expect(existsSync(join(project, ".motionpr/captures"))).toBe(false);
  });

  it("fails with an install hint when the browser is missing, and never substitutes another", async () => {
    const empty = await mkdtemp(join(tmpdir(), "motionpr-no-browsers-"));
    try {
      const r = await cli(["run", "--browser", TEST_BROWSER], project, {
        PLAYWRIGHT_BROWSERS_PATH: empty,
      });
      expect(r.code).toBe(2);
      expect(r.stderr).toContain(`npx motionpr install ${TEST_BROWSER}`);
      expect(r.stderr).toContain("never substitutes another browser");
      const json = await cli(
        ["capture", "--json", "--browser", "chromium,firefox,webkit"],
        project,
        {
          PLAYWRIGHT_BROWSERS_PATH: empty,
        },
      );
      expect(json.code).toBe(2);
      const error = JSON.parse(json.stdout) as { error: { code: string; hint: string } };
      expect(error.error.code).toBe("BROWSER_NOT_INSTALLED");
      expect(error.error.hint).toContain("npx motionpr install chromium firefox webkit");
      expect(existsSync(join(project, ".motionpr/captures"))).toBe(false);
      const doctor = await cli(["doctor", "--json"], project, { PLAYWRIGHT_BROWSERS_PATH: empty });
      expect(doctor.code).toBe(2);
      const checks = (JSON.parse(doctor.stdout) as { checks: { name: string; status: string }[] })
        .checks;
      const label = { chromium: "Chromium", firefox: "Firefox", webkit: "WebKit" }[TEST_BROWSER];
      expect(checks.find((c) => c.name === `${label} binary`)!.status).toBe("fail");
      expect(checks.find((c) => c.name === `${label} launch`)!.status).toBe("fail");
    } finally {
      await rm(empty, { recursive: true, force: true });
    }
  });

  it("install takes engine names or --all and checks options against them", async () => {
    const named = await cli(["install", "firefox", "webkit", "--dry-run"], project);
    expect(named.code, named.stderr).toBe(0);
    expect(named.stdout).toMatch(/Firefox [\d.]+ \(playwright firefox/);
    expect(named.stdout).toMatch(/WebKit [\d.]+ \(playwright webkit/);
    expect(named.stdout).not.toContain("playwright chromium");
    const all = await cli(["install", "--all", "--dry-run"], project);
    expect(all.code).toBe(0);
    for (const engine of ["chromium", "firefox", "webkit"])
      expect(all.stdout).toContain(`playwright ${engine}`);
    // Without names: the engine the run would use (MOTIONPR_BROWSER here).
    const fallback = await cli(["install", "--dry-run"], project);
    expect(fallback.stdout).toContain(`playwright ${TEST_BROWSER}`);
    const shell = await cli(["install", "firefox", "--only-shell", "--dry-run"], project);
    expect(shell.code).toBe(2);
    expect(shell.stderr).toContain("--only-shell only applies to Chromium");
  });

  it("exits 2 when a scenario fails during capture", async () => {
    const broken = await pageProject("motionpr-broken-", [
      { type: "click", selector: "[data-testid=missing]", timeout: 300 },
      { type: "capture", label: "never" },
    ]);
    try {
      const r = await cli(["capture"], broken);
      expect(r.code).toBe(2);
      expect(r.stderr).toContain("1 scenario failed during capture");
    } finally {
      await rm(broken, { recursive: true, force: true });
    }
  });
});

describe.runIf(DEFAULT_ENGINE_RUN)(
  "several browsers in one project (Chromium, Firefox, WebKit)",
  () => {
    let project: string;
    beforeAll(async () => {
      project = await pageProject("motionpr-multi-");
    });
    afterAll(async () => {
      await rm(project, { recursive: true, force: true });
    });

    interface MultiRun {
      kind: string;
      exitCode: number;
      reportIndex: string;
      browsers: {
        browser: string;
        status: string;
        exitCode: number;
        capture: { version: string } | null;
        differences: { severity: string; title: string }[];
      }[];
    }

    it("keeps baselines, captures and reports apart per engine", async () => {
      const first = await cli(["run", "--browser", "all", "--json"], project);
      expect(first.code, first.stderr).toBe(0);
      const initial = JSON.parse(first.stdout) as MultiRun;
      expect(initial.kind).toBe("motionpr-run");
      expect(initial.browsers.map((b) => `${b.browser}:${b.status}`)).toEqual([
        "chromium:no-baseline",
        "firefox:no-baseline",
        "webkit:no-baseline",
      ]);
      expect(await readFile(initial.reportIndex, "utf8")).toMatch(
        /Chromium[\s\S]*Firefox[\s\S]*WebKit/,
      );
      for (const engine of ["chromium", "firefox", "webkit"]) {
        expect(existsSync(join(project, `.motionpr/report/${engine}/index.html`))).toBe(true);
        expect(existsSync(join(project, `.motionpr/captures/${engine}/LATEST`))).toBe(true);
      }

      const accepted = await cli(["baseline", "accept", "--browser", "all"], project);
      expect(accepted.code, accepted.stderr).toBe(0);
      for (const engine of ["chromium", "firefox", "webkit"]) {
        const bundle = JSON.parse(
          await readFile(join(project, `.motionpr/baseline/${engine}/capture.json`), "utf8"),
        ) as { environment: { browser: { name: string } } };
        expect(bundle.environment.browser.name).toBe(engine);
      }

      const same = await cli(["run", "--browser", "all", "--json"], project);
      expect(same.code, same.stderr).toBe(0);
      const unchanged = JSON.parse(same.stdout) as MultiRun;
      expect(unchanged.browsers.map((b) => `${b.browser}:${b.status}`)).toEqual([
        "chromium:passed",
        "firefox:passed",
        "webkit:passed",
      ]);
      for (const b of unchanged.browsers)
        expect(
          b.differences.filter((d) => d.severity !== "info").map((d) => d.title),
          b.browser,
        ).toEqual([]);

      // A regression, approved for Firefox only: the other engines still compare against theirs.
      await writeFile(join(project, "index.html"), PAGE(650));
      const firefox = await cli(["run", "--browser", "firefox"], project);
      expect(firefox.code).toBe(1);
      expect(firefox.stderr).toContain("Duration 300ms → 650ms");
      const chromiumBefore = await readFile(
        join(project, ".motionpr/baseline/chromium/capture.json"),
        "utf8",
      );
      expect(
        (await cli(["baseline", "accept", "--browser", "firefox", "--yes"], project)).code,
      ).toBe(0);
      expect(
        await readFile(join(project, ".motionpr/baseline/chromium/capture.json"), "utf8"),
      ).toBe(chromiumBefore);
      const mixed = await cli(["run", "--browser", "chromium,firefox,webkit", "--json"], project);
      expect(mixed.code).toBe(1);
      const result = JSON.parse(mixed.stdout) as MultiRun;
      expect(result.exitCode).toBe(1);
      expect(result.browsers.map((b) => `${b.browser}:${b.status}`)).toEqual([
        "chromium:failed",
        "firefox:passed",
        "webkit:failed",
      ]);

      // The same run with every engine at the same time: the same results, each engine's output
      // and step summary in engine order.
      const summary = join(project, "parallel-summary.md");
      const together = await cli(["run", "--browser", "all", "--parallel", "--json"], project, {
        GITHUB_STEP_SUMMARY: summary,
      });
      expect(together.code, together.stderr).toBe(1);
      const parallel = JSON.parse(together.stdout) as MultiRun;
      expect(parallel.exitCode).toBe(1);
      expect(parallel.browsers.map((b) => `${b.browser}:${b.status}`)).toEqual([
        "chromium:failed",
        "firefox:passed",
        "webkit:failed",
      ]);
      for (const b of [parallel.browsers[0]!, parallel.browsers[2]!])
        expect(b.differences.map((d) => d.title).join("\n"), b.browser).toContain(
          "Duration 300ms → 650ms",
        );
      expect(together.stderr).toContain("engines at the same time");
      expect(together.stderr).toMatch(
        /\n {2}Chromium\n[\s\S]*\n {2}Firefox\n[\s\S]*\n {2}WebKit\n/,
      );
      expect(await readFile(summary, "utf8")).toMatch(
        /### Chromium[\s\S]*### Firefox[\s\S]*### WebKit/,
      );
    }, 420_000);

    it("refuses to compare different engines unless asked, and marks cross-browser results", async () => {
      const refused = await cli(
        [
          "compare",
          "--json",
          "--browser",
          "webkit",
          "--baseline",
          ".motionpr/baseline/chromium",
          "--no-report",
        ],
        project,
      );
      expect(refused.code).toBe(2);
      expect((JSON.parse(refused.stdout) as { error: { code: string } }).error.code).toBe(
        "BROWSER_MISMATCH",
      );

      const cross = await cli(
        ["compare", "--json", "--browser", "webkit", "--against", "chromium"],
        project,
      );
      expect([0, 1]).toContain(cross.code);
      const result = JSON.parse(cross.stdout) as {
        crossBrowser: boolean;
        baseline: { browserName: string };
        candidate: { browserName: string };
        diagnostics: { code: string }[];
        differences: { category: string; severity: string }[];
        report: string;
      };
      expect(result.crossBrowser).toBe(true);
      expect(result.baseline.browserName).toBe("chromium");
      expect(result.candidate.browserName).toBe("webkit");
      expect(result.diagnostics.map((d) => d.code)).toContain("CROSS_BROWSER_COMPARISON");
      expect(
        result.differences
          .filter((d) => d.category === "visual")
          .every((d) => d.severity === "uncertain"),
      ).toBe(true);
      expect(result.report).toContain("chromium-vs-webkit");
    }, 120_000);

    it("reads a 0.1 single-browser baseline and migrates it on request", async () => {
      const base = join(project, ".motionpr/baseline");
      const { rename } = await import("node:fs/promises");
      await rename(join(base, "chromium/capture.json"), join(base, "capture.json"));
      await rename(join(base, "chromium/assets"), join(base, "assets"));
      await rm(join(base, "chromium"), { recursive: true });
      const status = await cli(["baseline", "status", "--json"], project);
      const statusJson = JSON.parse(status.stdout) as {
        baselines: Record<string, { legacyLayout: boolean } | null>;
      };
      expect(statusJson.baselines.chromium!.legacyLayout).toBe(true);
      expect(statusJson.baselines.firefox!.legacyLayout).toBe(false);
      const run = await cli(["run", "--browser", "chromium"], project);
      expect(run.code).toBe(1); // the 650 ms change, against the migrated-to-be baseline
      expect(run.stderr).toContain("baseline migrate");
      const migrated = await cli(["baseline", "migrate"], project);
      expect(migrated.code).toBe(0);
      expect(existsSync(join(base, "chromium/capture.json"))).toBe(true);
      expect(existsSync(join(base, "capture.json"))).toBe(false);
      expect((await cli(["baseline", "migrate"], project)).stderr).toContain("Nothing to migrate");
    }, 120_000);
  },
);

describe(`motionpr run --against (${TEST_BROWSER})`, () => {
  let project: string;
  let againstPort: number;
  let commit: string;

  const git = async (...args: string[]) => {
    const { execFileSync } = await import("node:child_process");
    return execFileSync("git", args, {
      cwd: project,
      encoding: "utf8",
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: "t",
        GIT_AUTHOR_EMAIL: "t@example.com",
        GIT_COMMITTER_NAME: "t",
        GIT_COMMITTER_EMAIL: "t@example.com",
      },
    }).trim();
  };

  beforeAll(async () => {
    const { realpath, symlink } = await import("node:fs/promises");
    project = await realpath(await mkdtemp(join(tmpdir(), "motionpr-against-cli-")));
    againstPort = 45000 + Math.floor(Math.random() * 2000);
    await writeFile(
      join(project, "package.json"),
      JSON.stringify({ name: "against", type: "module" }),
    );
    await writeFile(join(project, "server.mjs"), SERVER);
    await writeFile(join(project, "index.html"), PAGE(300));
    await writeFile(join(project, ".gitignore"), "node_modules/\n.motionpr/\nsummary.md\n");
    await writeFile(
      join(project, "motionpr.config.mjs"),
      `import { defineConfig } from "@erenthedeveloper0/motionpr";
export default defineConfig({
  baseURL: "http://127.0.0.1:${againstPort}",
  webServer: { command: "node server.mjs", url: "http://127.0.0.1:${againstPort}" },
  capture: { frames: { enabled: false } },
  scenarios: [{ id: "panel", steps: [{ type: "click", selector: "[data-testid=toggle]" }, { type: "capture", label: "open" }] }],
});
`,
    );
    await writeFile(
      join(project, "no-server.config.mjs"),
      `export default { baseURL: "http://127.0.0.1:${againstPort}", scenarios: [{ id: "panel" }] };\n`,
    );
    await mkdir(join(project, "node_modules/@erenthedeveloper0"), { recursive: true });
    await symlink(
      join(ROOT, "packages/cli"),
      join(project, "node_modules/@erenthedeveloper0/motionpr"),
      "junction",
    );
    await git("init", "-q", "-b", "main");
    await git("config", "commit.gpgsign", "false");
    await git("add", "-A");
    await git("commit", "-q", "-m", "base");
    commit = await git("rev-parse", "HEAD");
  });

  afterAll(async () => {
    await rm(project, { recursive: true, force: true });
  });

  it("compares the working tree with a commit built and captured in a temporary worktree", async () => {
    await writeFile(join(project, "index.html"), PAGE(600));
    const env = { PORT: String(againstPort), GITHUB_STEP_SUMMARY: join(project, "summary.md") };
    const changed = await cli(["run", "--against", "main", "--json"], project, env);
    expect(changed.code, changed.stderr).toBe(1);
    const result = JSON.parse(changed.stdout) as {
      against: { ref: string; commit: string };
      browser: string;
      differences: { title: string }[];
      report: string;
    };
    expect(result.against).toEqual({ ref: "main", commit });
    expect(result.browser).toBe(TEST_BROWSER);
    expect(result.differences.map((d) => d.title)).toEqual(
      expect.arrayContaining([expect.stringContaining("Duration 300ms → 600ms")]),
    );
    expect(changed.stderr).toContain(
      `Checking out main (${commit.slice(0, 7)}) in a temporary worktree`,
    );
    expect(await readFile(join(project, "summary.md"), "utf8")).toContain(
      `Compared with \`main\` (\`${commit.slice(0, 7)}\`), built and captured in this run.`,
    );
    expect(await readFile(result.report, "utf8")).toContain("temporary git worktree");
    const base = JSON.parse(
      await readFile(join(project, `.motionpr/tmp/base/${TEST_BROWSER}/capture.json`), "utf8"),
    ) as { project: { git?: { commit?: string; branch?: string } } };
    expect(base.project.git).toEqual({ commit, branch: "main" });
    // No committed baseline was needed or written, and the worktree is gone.
    expect(existsSync(join(project, ".motionpr/baseline"))).toBe(false);
    expect((await git("worktree", "list", "--porcelain")).match(/^worktree /gm)).toHaveLength(1);

    await writeFile(join(project, "index.html"), PAGE(300));
    const same = await cli(["run", "--against", "HEAD", "--json"], project, env);
    expect(same.code, same.stderr).toBe(0);
    const sameResult = JSON.parse(same.stdout) as {
      summary: { status: string; counts: { critical: number; warning: number } };
    };
    expect(sameResult.summary.status).toBe("passed");
    expect(sameResult.summary.counts.critical + sameResult.summary.counts.warning).toBe(0);
  }, 180_000);

  it("refuses what it cannot compare with exit 2, before checking anything out", async () => {
    const env = { PORT: String(againstPort) };
    const unknown = await cli(["run", "--against", "no-such-branch", "--json"], project, env);
    expect(unknown.code).toBe(2);
    expect((JSON.parse(unknown.stdout) as { error: { code: string } }).error.code).toBe(
      "GIT_REF_NOT_FOUND",
    );
    const option = await cli(["run", "--against=--output=x", "--json"], project, env);
    expect(option.code).toBe(2);
    expect((JSON.parse(option.stdout) as { error: { code: string } }).error.code).toBe(
      "GIT_REF_NOT_FOUND",
    );
    const noServer = await cli(["run", "--against", "main", "--no-web-server"], project, env);
    expect(noServer.code).toBe(2);
    expect(noServer.stderr).toContain("--against cannot be combined with --no-web-server");
    const unconfigured = await cli(
      ["run", "--against", "main", "-c", "no-server.config.mjs"],
      project,
      env,
    );
    expect(unconfigured.code).toBe(2);
    expect(unconfigured.stderr).toContain("--against needs a configured webServer");

    const { createServer } = await import("node:http");
    const running = createServer((_req, res) => res.end("someone else"));
    await new Promise<void>((done) => running.listen(againstPort, "127.0.0.1", () => done()));
    try {
      const busy = await cli(["run", "--against", "main"], project, env);
      expect(busy.code).toBe(2);
      expect(busy.stderr).toContain(`Something is already serving http://127.0.0.1:${againstPort}`);
    } finally {
      await new Promise<void>((done) => running.close(() => done()));
    }
    expect((await git("worktree", "list", "--porcelain")).match(/^worktree /gm)).toHaveLength(1);
  }, 120_000);
});

describe(`filtered runs (${TEST_BROWSER})`, () => {
  it("compares `run -s` with the selected part of the baseline (was: the rest critical as removed)", async () => {
    const { symlink } = await import("node:fs/promises");
    const project = await mkdtemp(join(tmpdir(), "motionpr-filtered-"));
    const filteredPort = 47000 + Math.floor(Math.random() * 2000);
    try {
      await writeFile(join(project, "package.json"), JSON.stringify({ name: "f", type: "module" }));
      await writeFile(join(project, "server.mjs"), SERVER);
      await writeFile(join(project, "index.html"), PAGE(300));
      const open = `steps: [{ type: "click", selector: "[data-testid=toggle]" }, { type: "capture", label: "open" }]`;
      await writeFile(
        join(project, "motionpr.config.mjs"),
        `export default {
  baseURL: "http://127.0.0.1:${filteredPort}",
  webServer: { command: "node server.mjs", url: "http://127.0.0.1:${filteredPort}" },
  capture: { frames: { enabled: false } },
  scenarios: [{ id: "one", ${open} }, { id: "two", ${open} }],
};
`,
      );
      await mkdir(join(project, "node_modules/@erenthedeveloper0"), { recursive: true });
      await symlink(
        join(ROOT, "packages/cli"),
        join(project, "node_modules/@erenthedeveloper0/motionpr"),
        "junction",
      );
      const env = { PORT: String(filteredPort) };
      expect((await cli(["run"], project, env)).code).toBe(0);
      expect((await cli(["baseline", "accept"], project)).code).toBe(0);

      const filtered = await cli(["run", "-s", "one", "--json"], project, env);
      expect(filtered.code, filtered.stderr).toBe(0);
      const result = JSON.parse(filtered.stdout) as {
        scenarios: { key: string }[];
        differences: unknown[];
        diagnostics: { code: string }[];
        capture: { dir: string };
      };
      expect(result.scenarios.map((s) => s.key)).toEqual(["one@default"]);
      expect(result.differences).toEqual([]);
      expect(result.diagnostics.map((d) => d.code)).toContain("PARTIAL_CAPTURE");
      const capture = JSON.parse(
        await readFile(join(result.capture.dir, "capture.json"), "utf8"),
      ) as {
        selection?: unknown;
      };
      expect(capture.selection).toEqual({ scenarios: ["one"] });
      // No budget configured: the JSON output has no budgets field.
      expect(result).not.toHaveProperty("budgets");
    } finally {
      await rm(project, { recursive: true, force: true });
    }
  }, 120_000);
});

describe(`motion budgets (${TEST_BROWSER})`, () => {
  const BUDGETS = (failOn = "warning") => `
  budgets: {
    maxDuration: 1000,
    durations: { fast: 200, base: 300 },
    easings: { "--ease-out-expo": "cubic-bezier(.16,1,.3,1)" },
    layoutProperties: true,
    failOn: "${failOn}",
  },`;
  interface Budgets {
    status: string;
    rules: string[];
    findings: { rule: string; element?: string; value: string; allowed: string }[];
  }

  it("checks every capture and run against the budgets, without a baseline", async () => {
    const project = await pageProject("motionpr-budgets-", DEFAULT_STEPS, BUDGETS());
    const summary = join(project, "summary.md");
    try {
      const within = await cli(["capture", "--json"], project);
      expect(within.code, within.stderr).toBe(0);
      const ok = (JSON.parse(within.stdout) as { budgets: Budgets }).budgets;
      expect(ok.status).toBe("passed");
      expect(ok.rules).toEqual(["max-duration", "duration", "easing", "layout-property"]);
      expect(ok.findings).toEqual([]);

      await writeFile(join(project, "index.html"), PAGE(450));
      const over = await cli(["capture", "--json"], project);
      expect(over.code, over.stderr).toBe(1);
      const broken = (JSON.parse(over.stdout) as { budgets: Budgets }).budgets;
      expect(broken.status).toBe("failed");
      expect(broken.findings).toEqual([
        expect.objectContaining({
          rule: "duration",
          element: "test-id:panel",
          value: "450ms",
          allowed: "fast or base",
        }),
      ]);

      // run: the budgets fail it even without a baseline, in the terminal, the step summary and the report.
      const run = await cli(["run"], project, { GITHUB_STEP_SUMMARY: summary });
      expect(run.code, run.stderr).toBe(1);
      expect(run.stderr).toContain("OVER BUDGET");
      expect(run.stderr).toContain("test-id:panel animates transform for 450ms");
      const markdown = await readFile(summary, "utf8");
      expect(markdown).toContain("### Motion budgets · over budget");
      expect(markdown).toContain("| `duration` |");
      const html = await readFile(
        join(project, ".motionpr/report", TEST_BROWSER, "index.html"),
        "utf8",
      );
      expect(html).toContain('"budgets":{"status":"failed"');

      // With a baseline: an unchanged comparison still fails on the budgets.
      expect((await cli(["baseline", "accept", "--yes"], project)).code).toBe(0);
      const compared = await cli(["run", "--json"], project);
      expect(compared.code, compared.stderr).toBe(1);
      const result = JSON.parse(compared.stdout) as {
        summary: { status: string };
        diagnostics: { code: string }[];
        budgets: Budgets;
      };
      expect(result.summary.status).toBe("passed");
      expect(result.budgets.status).toBe("failed");

      // Budgets are not part of the config hash: changing them leaves the baseline comparable.
      const config = join(project, "motionpr.config.mjs");
      await writeFile(
        config,
        (await readFile(config, "utf8")).replace('failOn: "warning"', 'failOn: "never"'),
      );
      const reported = await cli(["run", "--json"], project);
      expect(reported.code, reported.stderr).toBe(0);
      const only = JSON.parse(reported.stdout) as typeof result;
      expect(only.budgets.status).toBe("passed");
      expect(only.budgets.findings).toHaveLength(1);
      expect(only.diagnostics.map((d) => d.code)).not.toContain("CONFIG_DIFFERS");
    } finally {
      await rm(project, { recursive: true, force: true });
    }
  }, 180_000);
});

describe(`motion accessibility audit (${TEST_BROWSER})`, () => {
  // A slide that ignores reduced motion, a zoom that honours it (a fade instead), a marquee that
  // loops from load, and an anchor link scrolled smoothly by `scroll-behavior: smooth`.
  const A11Y_PAGE = `<!doctype html><html><head><meta charset="utf-8"><style>
html{scroll-behavior:smooth}
body{margin:0;background:#fff;height:3000px}
.panel{position:absolute;left:0;top:0;width:200px;height:200px;background:#222;transform:translateX(-100%);transition:transform 300ms ease-out}
.open .panel{transform:none}
.zoom{position:absolute;left:300px;top:40px;width:120px;height:120px;background:#06c;transform:scale(.5);opacity:.5;transition:transform 300ms ease-out,opacity 300ms}
.open .zoom{transform:none;opacity:1}
@media (prefers-reduced-motion: reduce){.zoom{transform:none;transition:opacity 300ms}}
.marquee{position:absolute;left:0;top:300px;width:80px;height:20px;background:#c60;animation:slide 2s linear infinite}
@keyframes slide{to{transform:translateX(300px)}}
button{position:absolute;right:20px;top:20px}
a{position:absolute;right:20px;top:60px}
#end{position:absolute;top:2400px}
</style></head><body>
<button data-testid="toggle" onclick="document.body.classList.toggle('open')">Toggle</button>
<a data-testid="jump" href="#end">Jump</a>
<div class="panel" data-testid="panel"></div>
<div class="zoom" data-testid="zoom"></div>
<div class="marquee" data-testid="marquee"></div>
<div id="end" data-testid="end">End</div>
</body></html>`;
  const STEPS = [
    { type: "click", selector: "[data-testid=toggle]" },
    { type: "capture", label: "open" },
    { type: "click", selector: "[data-testid=jump]" },
    { type: "waitForScrollSettled" },
    { type: "capture", label: "jump" },
  ];
  interface Audit {
    status: string;
    failOn: string;
    rules: string[];
    checked: { scenarios: number; animations: number; fullMotionAnimations: number | null };
    findings: {
      rule: string;
      wcag: string;
      checkpoint: string;
      element: string;
      distance: number | null;
      fullMotion: { status: string } | null;
      message: string;
    }[];
  }
  const found = (a: Audit) =>
    a.findings.map((f) => `${f.checkpoint} ${f.rule} ${f.element}`).sort();

  it("captures again with prefers-reduced-motion: reduce and names what still moves", async () => {
    const project = await pageProject(
      "motionpr-a11y-",
      STEPS,
      `
  accessibility: { enabled: true },`,
    );
    await writeFile(join(project, "index.html"), A11Y_PAGE);
    const summary = join(project, "summary.md");
    try {
      const captured = await cli(["capture", "--json"], project);
      expect(captured.code, captured.stderr).toBe(0);
      const audit = (JSON.parse(captured.stdout) as { accessibility: Audit }).accessibility;
      expect(audit.status).toBe("passed");
      expect(audit.failOn).toBe("never");
      expect(audit.checked.scenarios).toBe(1);
      // Full motion: the slide, and the zoom's scale and fade. Reduced: the slide, the fade alone,
      // and the marquee at page load.
      expect(audit.checked).toMatchObject({ animations: 3, fullMotionAnimations: 3 });
      // Stored with the (full-motion) capture.
      const latest = join(project, ".motionpr/captures", TEST_BROWSER, "LATEST");
      const id = (await readFile(latest, "utf8")).trim();
      const stored = JSON.parse(
        await readFile(
          join(project, ".motionpr/captures", TEST_BROWSER, id, "capture.json"),
          "utf8",
        ),
      ) as {
        accessibility: Audit;
        settings: { reducedMotion: string };
        scenarios: { checkpoints: { label: string; scrollMotion: { id: string }[] }[] }[];
      };
      expect(found(stored.accessibility)).toEqual(found(audit));
      expect(stored.settings.reducedMotion).toBe("no-preference");
      // Whether this browser animates `scroll-behavior: smooth` here at all: Chromium on Windows
      // follows the system's animation effects and jumps when they are off, as on GitHub's
      // Windows runners (see containers.integration.test.ts). The full-motion capture shows it.
      const smoothScrollAnimates = stored.scenarios[0]!.checkpoints.find(
        (c) => c.label === "jump",
      )!.scrollMotion.some((r) => r.id === "native:window:vertical");
      if (process.platform !== "win32") expect(smoothScrollAnimates).toBe(true);
      // The marquee started before the clicks; the reduced-motion capture adds a checkpoint at
      // page load to see it. Where the anchor jump glides with full motion, it still glides.
      const expected = [
        ...(smoothScrollAnimates ? ["jump smooth-scroll window"] : []),
        "open large-translation test-id:panel",
        "page load (reduced-motion audit) autoplay-loop test-id:marquee",
      ];
      expect(found(audit)).toEqual(expected);
      const slide = audit.findings.find((f) => f.rule === "large-translation")!;
      expect(slide).toMatchObject({ wcag: "2.3.3", distance: 200 });
      expect(slide.fullMotion?.status).toBe("unchanged");
      const loop = audit.findings.find((f) => f.rule === "autoplay-loop")!;
      expect(loop).toMatchObject({ wcag: "2.2.2", fullMotion: null });
      // The zoom honours reduced motion: it fades instead, and is not named.
      expect(audit.findings.some((f) => f.element === "test-id:zoom")).toBe(false);

      // run: terminal, step summary and report; never fails the run by default.
      const run = await cli(["run"], project, { GITHUB_STEP_SUMMARY: summary });
      expect(run.code, run.stderr).toBe(0);
      expect(run.stderr).toContain("capturing again with prefers-reduced-motion: reduce");
      expect(run.stderr).toContain("Reduced motion");
      expect(run.stderr).toContain("test-id:panel still moves 200px");
      const markdown = await readFile(summary, "utf8");
      expect(markdown).toContain(`### Reduced motion · ${expected.length} findings`);
      expect(markdown).toContain("| `large-translation` | 2.3.3 |");
      const html = await readFile(
        join(project, ".motionpr/report", TEST_BROWSER, "index.html"),
        "utf8",
      );
      expect(html).toContain('"accessibility":{"status":"passed"');

      // --no-accessibility skips it; failOn makes findings fail a capture.
      const skipped = await cli(["capture", "--json", "--no-accessibility"], project);
      expect(skipped.code, skipped.stderr).toBe(0);
      expect(JSON.parse(skipped.stdout)).not.toHaveProperty("accessibility");
      const config = join(project, "motionpr.config.mjs");
      await writeFile(
        config,
        (await readFile(config, "utf8")).replace(
          "accessibility: { enabled: true }",
          'accessibility: { enabled: false, failOn: "warning", ignore: { elements: ["test-id:marquee"] } }',
        ),
      );
      const strict = await cli(["capture", "--accessibility"], project);
      expect(strict.code, strict.stderr).toBe(1);
      expect(strict.stderr).toContain("Motion that reduced motion should take away");
      expect(strict.stderr).not.toContain("test-id:marquee");
    } finally {
      await rm(project, { recursive: true, force: true });
    }
  }, 240_000);

  it("audits a config that already captures reduced motion without a second capture", async () => {
    const project = await pageProject(
      "motionpr-a11y-reduce-",
      [{ type: "capture", label: "load" }, ...STEPS.slice(0, 2)],
      `
  accessibility: { enabled: true },`,
    );
    await writeFile(join(project, "index.html"), A11Y_PAGE);
    const config = join(project, "motionpr.config.mjs");
    await writeFile(
      config,
      (await readFile(config, "utf8")).replace(
        "browser: { viewport",
        'browser: { reducedMotion: "reduce", viewport',
      ),
    );
    try {
      const r = await cli(["capture", "--json"], project);
      expect(r.code, r.stderr).toBe(0);
      const audit = (JSON.parse(r.stdout) as { accessibility: Audit }).accessibility;
      expect(audit.checked.fullMotionAnimations).toBeNull();
      expect(found(audit)).toEqual([
        "load autoplay-loop test-id:marquee",
        "open large-translation test-id:panel",
      ]);
      expect(audit.findings.every((f) => f.fullMotion === null)).toBe(true);
    } finally {
      await rm(project, { recursive: true, force: true });
    }
  }, 120_000);
});

describe(`animated previews and report links (${TEST_BROWSER})`, () => {
  interface Preview {
    file: string;
    scenario: string;
    checkpoint: string;
    time: number;
    width: number;
    height: number;
    frames: number;
  }

  it("writes a preview of each changed checkpoint next to the report, with summary.md", async () => {
    // The real path: the CLI prints paths under the resolved temporary directory.
    const project = await realpath(await pageProject("motionpr-previews-"));
    const report = join(project, ".motionpr/report", TEST_BROWSER);
    const stepSummary = join(project, "step-summary.md");
    try {
      // Without a baseline: summary.md holds the capture summary, and there is nothing to preview.
      const first = await cli(["run"], project);
      expect(first.code, first.stderr).toBe(0);
      expect(await readFile(join(report, "summary.md"), "utf8")).toContain("capture only");
      expect(existsSync(join(report, "previews"))).toBe(false);
      expect((await cli(["baseline", "accept", "--yes"], project)).code).toBe(0);

      await writeFile(join(project, "index.html"), PAGE(650));
      const run = await cli(["run", "--json"], project, { GITHUB_STEP_SUMMARY: stepSummary });
      expect(run.code, run.stderr).toBe(1);
      const result = JSON.parse(run.stdout) as { summaryFile: string; previews: Preview[] };
      expect(result.summaryFile).toBe(join(report, "summary.md"));
      expect(result.previews).toEqual([
        expect.objectContaining({
          file: join(report, "previews/01-panel-default-open.png"),
          scenario: "panel@default",
          checkpoint: "open",
        }),
      ]);
      const preview = result.previews[0]!;
      // An animated PNG: both sides side by side, more than a start and an end.
      const apng = readApng(await readFile(preview.file));
      expect([apng.width, apng.height]).toEqual([preview.width, preview.height]);
      expect(apng.frames.length).toBe(preview.frames);
      expect(apng.frames.length).toBeGreaterThan(5);
      expect(apng.plays).toBe(0);

      const summary = await readFile(result.summaryFile, "utf8");
      expect(summary).toContain("motion regression detected");
      expect(summary).toContain("### Animated previews");
      expect(summary).toContain(
        `(previews/01-panel-default-open.png)](index.html#scenario=panel%40default&checkpoint=open&t=${Math.round(preview.time)})`,
      );
      expect(await readFile(stepSummary, "utf8")).toContain(
        `Animated previews of 1 changed checkpoint, baseline and current side by side: \`${TEST_BROWSER}/summary.md\` in the \`motionpr-report\` artifact.`,
      );

      const compared = await cli(["compare"], project);
      expect(compared.code).toBe(1);
      expect(compared.stderr).toMatch(/Previews {2}1 animated · .*summary\.md/);

      // previews.enabled: false removes them; summary.md stays.
      const config = join(project, "motionpr.config.mjs");
      await writeFile(
        config,
        (await readFile(config, "utf8")).replace(
          "scenarios: [",
          "previews: { enabled: false },\n  scenarios: [",
        ),
      );
      const regenerated = await cli(["report", "--regenerate", "--no-open"], project);
      expect(regenerated.code, regenerated.stderr).toBe(0);
      expect(existsSync(join(report, "previews"))).toBe(false);
      expect(await readFile(join(report, "summary.md"), "utf8")).not.toContain("Animated previews");
    } finally {
      await rm(project, { recursive: true, force: true });
    }
  }, 240_000);
});

describe(`sharded and parallel captures (${TEST_BROWSER})`, () => {
  interface CaptureJson {
    id: string;
    dir: string;
    scenarios: { key: string; status: string }[];
    selection?: { shard?: { index: number; total: number; keys: string[] } };
  }
  const ids = ["one", "two", "three"];

  it("merges --shard captures into what a serial capture holds, and accepts shards into a baseline", async () => {
    const project = await pageProject("motionpr-shards-");
    try {
      const config = join(project, "motionpr.config.mjs");
      await writeFile(
        config,
        (await readFile(config, "utf8"))
          .replace(
            "browser: { viewport: { width: 800, height: 500 } },",
            'browser: { viewports: [{ name: "wide", width: 900, height: 500 }, { name: "narrow", width: 500, height: 500 }] },',
          )
          .replace(
            "capture: { waitForNetworkIdle: false },",
            "capture: { waitForNetworkIdle: false, frames: { enabled: false } },",
          )
          .replace(
            /scenarios: \[\{ id: "panel", steps: (.*) \}\],/,
            (_, steps: string) =>
              `scenarios: ${JSON.stringify(ids)}.map((id) => ({ id, steps: ${steps} })),`,
          ),
      );
      const json = async (args: string[], code = 0) => {
        const r = await cli([...args, "--json"], project);
        expect(r.code, `${args.join(" ")}\n${r.stderr}`).toBe(code);
        return JSON.parse(r.stdout) as CaptureJson;
      };

      const serial = await json(["capture", "-o", "serial"]);
      const keys = serial.scenarios.map((s) => s.key);
      expect(keys).toEqual([
        "one@wide",
        "one@narrow",
        "two@wide",
        "two@narrow",
        "three@wide",
        "three@narrow",
      ]);

      // Three shards, captured in any order, two runs each.
      for (const i of [3, 1, 2]) {
        const part = await json(["capture", "--shard", `${i}/3`, "-o", `shards/${i}`]);
        expect(part.selection?.shard).toEqual({
          index: i,
          total: 3,
          keys: keys.slice((i - 1) * 2, i * 2),
        });
        expect(part.scenarios.map((s) => s.key)).toEqual(keys.slice((i - 1) * 2, i * 2));
      }
      const missing = await cli(["merge", "shards/1", "shards/3", "--json"], project);
      expect(missing.code).toBe(2);
      expect(JSON.parse(missing.stdout)).toMatchObject({
        error: { code: "MERGE_FAILED", message: "Missing shard 2/3." },
      });
      const merged = await json(["merge", "shards/2", "shards/3", "shards/1"]);
      expect(merged.scenarios.map((s) => s.key)).toEqual(keys);
      expect(merged.dir).toContain(join(".motionpr", "captures", TEST_BROWSER));

      // The merged capture holds what the serial capture holds.
      const same = await cli(
        ["compare", "--baseline", "serial", "--current", merged.dir, "--json", "--no-report"],
        project,
      );
      expect(same.code, same.stderr).toBe(0);
      const comparison = JSON.parse(same.stdout) as {
        scenarios: { key: string; status: string }[];
        differences: { severity: string; title: string }[];
        diagnostics: { code: string }[];
      };
      expect(comparison.scenarios.map((s) => `${s.key}:${s.status}`)).toEqual(
        keys.map((k) => `${k}:unchanged`),
      );
      expect(comparison.differences.filter((d) => d.severity !== "info")).toEqual([]);
      expect(comparison.diagnostics.map((d) => d.code)).not.toContain("PARTIAL_CAPTURE");
      expect(comparison.diagnostics.map((d) => d.code)).not.toContain("CONFIG_DIFFERS");

      // Three runs at a time hold the same as one at a time.
      const workers = await json(["capture", "--workers", "3", "-o", "workers"]);
      expect(workers.scenarios.map((s) => s.key)).toEqual(keys);
      const parallelSame = await cli(
        ["compare", "--baseline", "serial", "--current", "workers", "--json", "--no-report"],
        project,
      );
      expect(parallelSame.code, parallelSame.stderr).toBe(0);
      expect(
        (JSON.parse(parallelSame.stdout) as typeof comparison).differences.filter(
          (d) => d.severity !== "info",
        ),
      ).toEqual([]);

      // run --shard compares the shard with its part of the baseline.
      expect((await cli(["baseline", "accept", "--from", "serial", "--yes"], project)).code).toBe(
        0,
      );
      await writeFile(join(project, "index.html"), PAGE(650));
      const shardRun = await cli(["run", "--shard", "2/3", "--json"], project);
      expect(shardRun.code, shardRun.stderr).toBe(1);
      const shardResult = JSON.parse(shardRun.stdout) as typeof comparison;
      expect(shardResult.scenarios.map((s) => `${s.key}:${s.status}`)).toEqual([
        "two@wide:changed",
        "two@narrow:changed",
      ]);
      expect(shardResult.diagnostics.map((d) => d.code)).toContain("PARTIAL_CAPTURE");

      // Accepting the shard updates its two runs and keeps the other four (was: replaced the
      // baseline with the shard, dropping them).
      const accepted = await cli(["baseline", "accept", "--yes", "--json"], project);
      expect(accepted.code, accepted.stderr).toBe(0);
      expect(JSON.parse(accepted.stdout)).toMatchObject({
        partial: {
          replaced: ["two@wide", "two@narrow"],
          added: [],
          removed: [],
          kept: ["one@wide", "one@narrow", "three@wide", "three@narrow"],
        },
      });
      const full = await cli(["run", "--json"], project);
      expect(full.code).toBe(1);
      const after = JSON.parse(full.stdout) as typeof comparison;
      expect(after.scenarios.map((s) => `${s.key}:${s.status}`)).toEqual([
        "one@wide:changed",
        "one@narrow:changed",
        "two@wide:unchanged",
        "two@narrow:unchanged",
        "three@wide:changed",
        "three@narrow:changed",
      ]);
    } finally {
      await rm(project, { recursive: true, force: true });
    }
  }, 300_000);
});
