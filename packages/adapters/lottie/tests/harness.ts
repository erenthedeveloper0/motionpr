import { cp, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import type { Browser } from "playwright-core";
import { resolveConfig, type CaptureBundle, type MotionprConfig } from "@motionpr/core";
import { launchBrowser, runCapture } from "@motionpr/capture";
import { serveDirectory, type StaticServer } from "../../../capture/tests/helpers/static-server.ts";
import { TEST_BROWSER } from "../../../capture/tests/helpers/browser.ts";

export interface Captured {
  bundle: CaptureBundle;
  dir: string;
}

export interface Harness {
  server: StaticServer;
  browser: Browser;
  capture(path: string, steps: unknown[], over?: Partial<MotionprConfig>): Promise<Captured>;
  close(): Promise<void>;
}

/** Serves the fixtures with lottie-web's own browser build and the adapter as an IIFE. */
export async function startHarness(): Promise<Harness> {
  const root = await mkdtemp(join(tmpdir(), "motionpr-lottie-"));
  await cp(fileURLToPath(new URL("./fixtures", import.meta.url)), root, { recursive: true });
  const adapter = await build({
    entryPoints: [fileURLToPath(new URL("../src/index.ts", import.meta.url))],
    bundle: true,
    format: "iife",
    globalName: "MotionprLottie",
    write: false,
    platform: "browser",
  });
  await writeFile(join(root, "adapter.js"), adapter.outputFiles[0]!.text);
  const player =
    process.env.MOTIONPR_TEST_LOTTIE ??
    createRequire(import.meta.url).resolve("lottie-web/build/player/lottie.js");
  await cp(player, join(root, "lottie.js"));
  const server = await serveDirectory(root);
  const browser = await launchBrowser(
    resolveConfig({ baseURL: server.url, scenarios: [{ id: "x" }] }),
    { browserName: TEST_BROWSER },
  );
  let n = 0;
  return {
    server,
    browser,
    async capture(path, steps, over = {}) {
      const config = resolveConfig({
        baseURL: server.url,
        browser: { viewport: { width: 900, height: 600 } },
        capture: { samples: 5, waitForNetworkIdle: false, frames: { enabled: false } },
        adapters: [{ name: "lottie", required: true }],
        scenarios: [{ id: "lottie", path, steps }],
        ...over,
      } as MotionprConfig);
      const dir = join(root, `out-${++n}`);
      const { bundle } = await runCapture({ config, rootDir: root, outputDir: dir, browser });
      return { bundle, dir };
    },
    async close() {
      await browser.close();
      await server.close();
      await rm(root, { recursive: true, force: true });
    },
  };
}
