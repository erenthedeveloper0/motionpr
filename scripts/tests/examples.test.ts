/**
 * The example projects (examples/) stay what their READMEs promise: standalone projects a user can
 * copy out of the repository and install with npm, whose configs validate against the real schema,
 * which CI runs (.github/workflows/examples.yml) against baselines it captured on Linux, and whose
 * READMEs show the edit the integration tests make and what MotionPR reports for it.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { EXAMPLE_PROJECTS } from "./example-projects.ts";

const root = fileURLToPath(new URL("../..", import.meta.url));
const read = (p: string) => readFileSync(join(root, p), "utf8");
const PACKAGE = "@erenthedeveloper0/motionpr";
const version = (JSON.parse(read("packages/cli/package.json")) as { version: string }).version;

interface PackageJson {
  name: string;
  private?: boolean;
  type?: string;
  scripts: Record<string, string>;
  engines?: { node?: string };
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
}

/** The example's config: the object literal after `defineConfig(`, evaluated outside CI. */
async function exampleConfig(dir: string) {
  const { resolveConfig } = await import("../../packages/core/src/index.ts");
  const file = ["motionpr.config.ts", "motionpr.config.mjs"].find((f) =>
    existsSync(join(root, dir, f)),
  );
  if (!file) throw new Error(`${dir} has no motionpr.config.ts or motionpr.config.mjs`);
  const code = read(`${dir}/${file}`);
  expect(code).toMatch(/^import \{ defineConfig \} from "@erenthedeveloper0\/motionpr";$/m);
  const at = code.indexOf("export default defineConfig({");
  expect(at, file).toBeGreaterThan(0);
  const body = code
    .slice(at + "export default defineConfig(".length)
    .trim()
    .replace(/\);\s*$/, "");
  return resolveConfig(new Function("process", `return (${body});`)({ env: {} }));
}

/** Source files of an example (not its dependencies, build output or MotionPR data). */
function sources(dir: string): string[] {
  const out: string[] = [];
  const walk = (rel: string) => {
    for (const entry of readdirSync(join(root, rel), { withFileTypes: true })) {
      if (["node_modules", "dist", ".astro", ".motionpr"].includes(entry.name)) continue;
      const path = `${rel}/${entry.name}`;
      if (entry.isDirectory()) walk(path);
      else if (/\.(?:html|css|js|mjs|ts|tsx|astro)$/.test(entry.name)) out.push(path);
    }
  };
  walk(dir);
  return out;
}

describe("example projects", () => {
  it("lists every directory in examples/, and CI runs each one", () => {
    const dirs = readdirSync(join(root, "examples"), { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name);
    expect([...dirs].sort()).toEqual(EXAMPLE_PROJECTS.map((e) => e.name).sort());
    const matrix = /^ {8}example: \[([^\]]+)\]$/m.exec(read(".github/workflows/examples.yml"));
    expect(matrix?.[1]!.split(",").map((s) => s.trim())).toEqual(
      EXAMPLE_PROJECTS.map((e) => e.name),
    );
  });

  it("introduces every example in examples/README.md", () => {
    const readme = read("examples/README.md");
    for (const { name } of EXAMPLE_PROJECTS) expect(readme).toContain(`](${name}/)`);
  });

  describe.each(EXAMPLE_PROJECTS)("$name", (example) => {
    const dir = `examples/${example.name}`;
    const pkg = JSON.parse(read(`${dir}/package.json`)) as PackageJson;

    it("is a standalone npm project that installs the published package", () => {
      expect(pkg.name).toBe(`motionpr-example-${example.name}`);
      expect(pkg.private).toBe(true);
      expect(pkg.type).toBe("module");
      expect(pkg.scripts.start, "npm start serves the site the config captures").toBeTruthy();
      expect(pkg.engines?.node).toMatch(/^>=22\.\d+\.\d+$/);
      expect(pkg.devDependencies?.[PACKAGE]).toBe(`^${version}`);
      // Nothing only this workspace can resolve, and exact versions for everything else.
      for (const [name, spec] of Object.entries({ ...pkg.dependencies, ...pkg.devDependencies }))
        if (name !== PACKAGE) expect(spec, name).toMatch(/^\d+\.\d+\.\d+$/);
      for (const file of ["README.md", ".gitignore", ".motionpr/.gitignore"])
        expect(existsSync(join(root, dir, file)), file).toBe(true);
      expect(read(`${dir}/.gitignore`)).toMatch(/^node_modules\/$/m);
    });

    it("keeps MotionPR's working data out of git the way `motionpr init` does", async () => {
      const { MOTIONPR_DIR_GITIGNORE } = await import("../../packages/cli/src/templates.ts");
      expect(read(`${dir}/.motionpr/.gitignore`)).toBe(MOTIONPR_DIR_GITIGNORE);
    });

    it("has a valid config that starts the site and fails on every change worth a review", async () => {
      const config = await exampleConfig(dir);
      expect(config.webServer).toMatchObject({ command: "npm start", url: config.baseURL });
      expect(config.baseURL).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
      expect(config.comparison.failOn).toBe("warning");
      expect(config.scenarios.length).toBeGreaterThanOrEqual(2);
      expect(config.adapters).toEqual(example.adapters.map((name) => ({ name, required: true })));
    });

    it("connects each adapter its config requires, from the published package", () => {
      const code = sources(dir)
        .map((f) => read(f))
        .join("\n");
      const connects: Record<string, RegExp> = {
        gsap: /import \{ motionprGsap \} from "@erenthedeveloper0\/motionpr\/gsap";[\s\S]*motionprGsap\.register\(gsap\)/,
        lenis:
          /import \{ motionprLenis \} from "@erenthedeveloper0\/motionpr\/lenis";[\s\S]*motionprLenis\.attach\(/,
        animejs: /motionprAnime\.register\(/,
      };
      for (const [adapter, pattern] of Object.entries(connects))
        expect(pattern.test(code), adapter).toBe(example.adapters.includes(adapter));
    });

    it("shows in its README how to run it, the change to try and what MotionPR reports", () => {
      const readme = read(`${dir}/README.md`);
      expect(readme).toMatch(/^# .+/);
      for (const command of ["npm install", "npx motionpr install", "npx motionpr run"])
        expect(readme, command).toContain(command);
      expect(readme).toContain(`\`${example.tryIt.file}\``);
      expect(readme).toContain(example.tryIt.from.trim());
      expect(readme).toContain(example.tryIt.to.trim());
      // The edit applies to exactly one place in the file.
      expect(read(`${dir}/${example.tryIt.file}`).split(example.tryIt.from)).toHaveLength(2);
      // Each finding the integration tests expect appears in the README's sample output.
      for (const pattern of example.finds) {
        const unanchored = new RegExp(pattern.source.replace(/^\^/, "").replace(/\$$/, ""));
        expect(unanchored.test(readme), String(pattern)).toBe(true);
      }
    });

    it("commits the baselines CI compares against, captured by CI on Linux", async () => {
      const config = await exampleConfig(dir);
      for (const engine of example.baselines) {
        const base = `${dir}/.motionpr/baseline/${engine}`;
        const capture = JSON.parse(read(`${base}/capture.json`)) as {
          environment: { platform: string; ci: boolean; browser: { name: string } };
          project: { name: string };
          scenarios: { id: string; status: string }[];
        };
        expect(capture.environment, engine).toMatchObject({
          platform: "linux",
          ci: true,
          browser: { name: engine },
        });
        expect(capture.project.name).toBe(config.project.name);
        expect(capture.scenarios.map((s) => s.id)).toEqual(config.scenarios.map((s) => s.id));
        for (const scenario of capture.scenarios)
          expect(scenario.status, scenario.id).toBe("passed");
        // Frames are committed: keep each baseline small enough to review and clone.
        const assets = join(root, base, "assets");
        const bytes = readdirSync(assets).reduce((n, f) => n + statSync(join(assets, f)).size, 0);
        expect(bytes, `${base}/assets`).toBeLessThan(1.5 * 1024 * 1024);
      }
    });
  });
});
