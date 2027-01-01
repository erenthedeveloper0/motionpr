/**
 * `motionpr record` end to end: the command with a scripted person instead of a window, and the
 * built binary where no window is needed (usage errors, Storybook). Requires `pnpm build` first.
 */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Page } from "playwright-core";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { serveDirectory, type StaticServer } from "../../capture/tests/helpers/static-server.ts";
import { TEST_BROWSER } from "../../capture/tests/helpers/browser.ts";
import { loadConfig } from "../src/config/load.ts";
import { recordCommand, recordUrl, type RecordCommandOptions } from "../src/commands/record.ts";

const BIN = fileURLToPath(new URL("../dist/bin.js", import.meta.url));
const ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const FIXTURES = join(ROOT, "packages/capture/tests/fixtures");

let server: StaticServer;
let dir: string;

beforeAll(async () => {
  if (!existsSync(BIN)) throw new Error("Build the CLI first: pnpm build");
  server = await serveDirectory(FIXTURES);
  dir = await mkdtemp(join(tmpdir(), "motionpr-cli-record-"));
  await writeFile(join(dir, "package.json"), JSON.stringify({ name: "recorded", type: "module" }));
  await mkdir(join(dir, "node_modules/@erenthedeveloper0"), { recursive: true });
  await symlink(
    join(ROOT, "packages/cli"),
    join(dir, "node_modules/@erenthedeveloper0/motionpr"),
    "junction",
  );
});
afterAll(async () => {
  await server.close();
  await rm(dir, { recursive: true, force: true });
});
afterEach(() => vi.restoreAllMocks());

/** Runs the command with `drive` as the person, and returns what it printed to stdout. */
async function run(
  options: RecordCommandOptions,
  url: string | undefined,
  drive: (page: Page) => Promise<void>,
): Promise<{ code: number; out: string }> {
  let out = "";
  vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
    out += String(chunk);
    return true;
  });
  vi.spyOn(process.stderr, "write").mockImplementation(() => true);
  try {
    const code = await recordCommand(
      { cwd: dir, browser: [TEST_BROWSER], color: false, ...options },
      url === undefined ? [] : [url],
      { drive, headless: true },
    );
    return { code, out };
  } finally {
    vi.restoreAllMocks();
  }
}

/** The built binary. */
function cli(args: string[], cwd = dir): Promise<{ code: number | null; out: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [BIN, ...args], {
      cwd,
      env: { ...process.env, NO_COLOR: "1", CI: "", MOTIONPR_BROWSER: TEST_BROWSER },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    child.stdout.on("data", (d: Buffer) => (out += d.toString()));
    child.stderr.on("data", (d: Buffer) => (out += d.toString()));
    child.on("exit", (code) => resolve({ code, out }));
  });
}

const openMenu = async (page: Page) => {
  await page.getByText("Open menu").click();
};

describe(`motionpr record (${TEST_BROWSER})`, () => {
  it("writes a whole config for a project without one, and `run` uses it", async () => {
    const { code } = await run(
      { output: "motionpr.config.ts", viewport: "800x600" },
      `${server.url}/record.html`,
      openMenu,
    );
    expect(code).toBe(0);
    const { config } = await loadConfig({ cwd: dir });
    expect(config.baseURL).toBe(server.url);
    expect(config.browser.viewport).toEqual({ width: 800, height: 600 });
    expect(config.scenarios).toMatchObject([
      {
        id: "record",
        path: "/record.html",
        steps: [{ type: "click" }, {}, { label: "open-menu" }],
      },
    ]);
    const captured = await cli(["capture", "--json"]);
    expect(captured.code, captured.out).toBe(0);
  });

  it("writes a module for a config that exists: its baseURL, and an id that is free", async () => {
    const { code } = await run({ output: "motion/menu.ts" }, "/record.html", openMenu);
    expect(code).toBe(0);
    const source = await readFile(join(dir, "motion/menu.ts"), "utf8");
    expect(source).toContain('import type { ScenarioConfig } from "@erenthedeveloper0/motionpr";');
    expect(source).toContain('id: "record-2",');
    expect(source).toContain('path: "/record.html",');
    await writeFile(
      join(dir, "uses.config.ts"),
      `import { defineConfig } from "@erenthedeveloper0/motionpr";
import recorded from "./motion/menu";
export default defineConfig({ baseURL: ${JSON.stringify(server.url)}, scenarios: [...recorded] });`,
    );
    const { config } = await loadConfig({ cwd: dir, config: "uses.config.ts" });
    expect(config.scenarios.map((s) => s.id)).toEqual(["record-2"]);

    // The file is not replaced by accident, and that is known before a browser opens.
    await expect(
      run({ output: "motion/menu.ts" }, "/record.html", () => Promise.reject(new Error("opened"))),
    ).rejects.toMatchObject({ code: "FILE_EXISTS" });
  });

  it("prints JSON with the replay's outcome, and leaves a replay with a missing secret out", async () => {
    const ok = await run({ json: true, id: "menu" }, "/record.html", openMenu);
    expect(ok.code).toBe(0);
    expect(JSON.parse(ok.out)).toMatchObject({
      scenario: { id: "menu", path: "/record.html" },
      check: { status: "passed", still: [] },
      output: null,
    });
    const secret = await run({ json: true }, "/record.html", async (page) => {
      await page.locator("#pw").click();
      await page.keyboard.type("hunter2");
    });
    expect(secret.code).toBe(0);
    expect(secret.out).not.toContain("hunter2");
    expect(JSON.parse(secret.out)).toMatchObject({
      secrets: [{ env: "MOTIONPR_PASSWORD" }],
      check: { status: "skipped" },
    });
  });

  it("exits 2 when the scenario does not run again, and keeps what was recorded", async () => {
    const file = join(dir, "once.html");
    await writeFile(
      file,
      `<!doctype html><button data-testid="a" onclick="localStorage.setItem('seen', 1)">Once</button>`,
    );
    const once = await serveDirectory(dir);
    try {
      const { code, out } = await run(
        { json: true, output: "once.json" },
        `${once.url}/once.html`,
        async (page) => {
          await page.getByTestId("a").click();
          // The next visit, the replay's, finds another page.
          await writeFile(file, "<!doctype html><p>Nothing to click</p>");
        },
      );
      expect(code).toBe(2);
      const result = JSON.parse(out) as { check: { status: string; error: string } };
      expect(result.check.status).toBe("failed");
      expect(result.check.error).toContain('[data-testid="a"]');
      expect(JSON.parse(await readFile(join(dir, "once.json"), "utf8"))).toHaveLength(1);
    } finally {
      await once.close();
    }
  });

  it("imports a Storybook from the built command, into a config of its own", async () => {
    const project = await mkdtemp(join(dir, "storybook-"));
    const made = await cli(
      ["record", `${server.url}/storybook/`, "--storybook", "-o", "motionpr.config.mjs"],
      project,
    );
    expect(made.code, made.out).toBe(0);
    expect(made.out).toContain("Panel › Opens");
    expect(made.out).toContain("Panel › Breaks did not run and was left out");
    expect(made.out).toContain("1 story has no motion");
    const source = await readFile(join(project, "motionpr.config.mjs"), "utf8");
    expect(source).toContain(`baseURL: "${server.url}"`);
    expect(source).toContain('path: "/storybook/iframe.html?id=panel--opens&viewMode=story"');
    const captured = await cli(["capture"], project);
    expect(captured.code, captured.out).toBe(0);
    expect(captured.out).toContain("2 animations");
  });

  it("rejects what it cannot record with exit 2, before a browser opens", async () => {
    const cases: [string[], string][] = [
      [["record", "ftp://x"], "pass an http(s) URL"],
      [["record", "/", "-o", "x.txt"], 'cannot write "x.txt"'],
      [["record", "/", "--browser", "all"], "Record with one browser"],
      [["record", "/", "--viewport", "huge"], 'Unknown viewport "huge"'],
      [["record", `${server.url}/`, "--storybook"], "No Storybook found"],
    ];
    const results = await Promise.all(cases.map(([args]) => cli(args)));
    results.forEach((r, i) => {
      expect(r.code, r.out).toBe(2);
      expect(r.out).toContain(cases[i]![1]);
    });
  });

  it("writes what was recorded when Ctrl+C ends it", async () => {
    if (process.platform === "win32") return; // no SIGINT to send to a child there
    const project = await mkdtemp(join(dir, "interrupted-"));
    const script = join(project, "record.mts");
    await writeFile(
      script,
      `import { recordCommand } from ${JSON.stringify(join(ROOT, "packages/cli/src/commands/record.ts"))};
import { installSignalHandlers } from ${JSON.stringify(join(ROOT, "packages/cli/src/runtime/signals.ts"))};
installSignalHandlers(() => undefined);
await recordCommand({ cwd: ${JSON.stringify(project)}, browser: [${JSON.stringify(TEST_BROWSER)}], output: "stopped.json" },
  [${JSON.stringify(`${server.url}/record.html`)}],
  { headless: true, drive: async (page) => {
    await page.getByText("Open menu").click();
    await new Promise(() => undefined);
  } });
`,
    );
    const child = spawn(process.execPath, [script], { stdio: ["ignore", "ignore", "pipe"] });
    const exit = new Promise<number | null>((resolve) => child.on("exit", resolve));
    let printed = "";
    // The checkpoint is announced on stderr, as all progress is.
    await Promise.race([
      exit,
      new Promise<void>((resolve) =>
        child.stderr.on("data", (d: Buffer) => {
          printed += d.toString();
          if (printed.includes("open-menu")) resolve();
        }),
      ),
    ]);
    child.kill("SIGINT");
    expect(await exit, printed).toBe(130);
    expect(JSON.parse(await readFile(join(project, "stopped.json"), "utf8"))).toMatchObject([
      { url: `${server.url}/record.html`, steps: [{ type: "click" }, {}, { label: "open-menu" }] },
    ]);
  });
});

describe("recordUrl", () => {
  it("reads URLs, hosts and paths the way they are typed", () => {
    expect(recordUrl("http://a.test/x?y", undefined)).toBe("http://a.test/x?y");
    expect(recordUrl("localhost:3000/a", undefined)).toBe("http://localhost:3000/a");
    expect(recordUrl("app.test", undefined)).toBe("http://app.test/");
    expect(recordUrl("/pricing", "http://localhost:3000/app")).toBe(
      "http://localhost:3000/app/pricing",
    );
    expect(recordUrl(undefined, "http://localhost:3000")).toBe("http://localhost:3000/");
    for (const bad of ["javascript:alert(1)", "file:///etc/passwd", "data:text/html,x"])
      expect(() => recordUrl(bad, "http://localhost:3000"), bad).toThrow(/http\(s\) URL/);
    expect(() => recordUrl("/a", undefined)).toThrow(/baseURL/);
  });
});
