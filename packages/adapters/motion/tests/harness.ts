import { cp, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import type { Browser } from "playwright-core";
import { resolveConfig, type CaptureBundle, type MotionprConfig } from "@motionpr/core";
import { launchBrowser, runCapture } from "@motionpr/capture";
import { serveDirectory, type StaticServer } from "../../../capture/tests/helpers/static-server.ts";
import { TEST_BROWSER } from "../../../capture/tests/helpers/browser.ts";

export interface Harness {
  root: string;
  server: StaticServer;
  browser: Browser;
  capture(path: string, steps: unknown[], over?: Partial<MotionprConfig>): Promise<CaptureBundle>;
  close(): Promise<void>;
}

const fixture = (name: string) => fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url));

async function bundle(entry: string, mode: "production" | "development", out: string) {
  const result = await build({
    entryPoints: [entry],
    bundle: true,
    format: "iife",
    write: false,
    platform: "browser",
    jsx: "automatic",
    define: { "process.env.NODE_ENV": JSON.stringify(mode) },
    logLevel: "silent",
  });
  await writeFile(out, result.outputFiles[0]!.text);
}

/**
 * Serves the fixtures with Motion bundled in: `motion.js` (vanilla `animate()`, production build),
 * `react.js` (React components, development build) and the adapter as an IIFE (`MotionprMotion`).
 */
export async function startHarness(): Promise<Harness> {
  const root = await mkdtemp(join(tmpdir(), "motionpr-motion-"));
  await cp(fileURLToPath(new URL("./fixtures", import.meta.url)), root, { recursive: true });
  const adapter = await build({
    entryPoints: [fileURLToPath(new URL("../src/index.ts", import.meta.url))],
    bundle: true,
    format: "iife",
    globalName: "MotionprMotion",
    write: false,
    platform: "browser",
  });
  await writeFile(join(root, "adapter.js"), adapter.outputFiles[0]!.text);
  await bundle(fixture("motion-entry.js"), "production", join(root, "motion.js"));
  await bundle(fixture("react-entry.jsx"), "development", join(root, "react.js"));
  await bundle(fixture("conformance-entry.js"), "production", join(root, "conformance.js"));
  const server = await serveDirectory(root);
  const browser = await launchBrowser(
    resolveConfig({ baseURL: server.url, scenarios: [{ id: "x" }] }),
    { browserName: TEST_BROWSER },
  );
  let n = 0;
  return {
    root,
    server,
    browser,
    async capture(path, steps, over = {}) {
      const config = resolveConfig({
        baseURL: server.url,
        browser: { viewport: { width: 900, height: 600 } },
        capture: { samples: 11, waitForNetworkIdle: false, frames: { enabled: false } },
        adapters: [{ name: "motion", required: true }],
        scenarios: [{ id: "motion", path, steps }],
        ...over,
      } as MotionprConfig);
      const { bundle: result } = await runCapture({
        config,
        rootDir: root,
        outputDir: join(root, `out-${++n}`),
        browser,
      });
      return result;
    },
    async close() {
      await browser.close();
      await server.close();
      await rm(root, { recursive: true, force: true });
    },
  };
}
