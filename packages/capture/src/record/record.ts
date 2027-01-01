/**
 * Records a scenario (`motionpr record`): opens a page with the agent and the in-page recorder,
 * and turns what the user does into steps until they close the window. `drive` does it without a
 * user, for scripts and tests.
 */
import type { Browser, Page } from "playwright-core";
import {
  MotionprError,
  effectiveBaseURL,
  resolveConfig,
  resolveViewports,
  type BrowserName,
  type ResolvedConfig,
  type ScenarioConfig,
  type Viewport,
} from "@motionpr/core";
import { RECORDER_SOURCE } from "../agent/agent-bundle.generated.ts";
import type { RecorderApi, RecorderOptions } from "../agent/recorder.ts";
import { browserNameOf, launchBrowser } from "../browser.ts";
import { newAgentContext } from "../runner.ts";
import { parseRecorderMessage } from "./messages.ts";
import {
  StepBuilder,
  relativeTo,
  slug,
  type RecordedSecret,
  type RecorderEvent,
  type RecordingNote,
} from "./steps.ts";

const BINDING = "__motionprRecord";
/** How long the end of a recording waits for motion that is still running. */
const FLUSH_MS = 3000;

export interface RecordScenarioOptions {
  /** The page to record. */
  url: string;
  /**
   * The project's config: its browser settings, adapters, test id attribute and ignore rules
   * apply, and the scenario's path is relative to `baseURL` when the page is under it.
   */
  config?: ResolvedConfig;
  /** What relative adapter scripts resolve from (default: the working directory). */
  rootDir?: string;
  /** Scenario id (default: made from the page's path, `home` for `/`). */
  id?: string;
  /** Engine to record with (default: the config's, or Chromium). */
  browserName?: BrowserName;
  /** Reuse a Playwright browser (its engine is used). */
  browser?: Browser;
  /** Default false: a person records in a window. */
  headless?: boolean;
  /** Size of the page (default: the config's first viewport). */
  viewport?: { width: number; height: number; deviceScaleFactor?: number };
  /** Ends the recording; what was recorded so far is returned. */
  signal?: AbortSignal;
  /** Ends the recording when it resolves, like closing the window. */
  until?: Promise<unknown>;
  /** Steps, checkpoints and notes as they are recorded. */
  onEvent?: (event: RecorderEvent) => void;
  /** Uses the page instead of a person; the recording ends when it returns. */
  drive?: (page: Page) => Promise<void>;
}

export interface Recording {
  /** Ready for `scenarios` in a config; values of `secrets` are empty strings in it. */
  scenario: ScenarioConfig;
  /** Fill steps whose value stayed in the page, and the environment variable to read instead. */
  secrets: RecordedSecret[];
  notes: RecordingNote[];
  browser: BrowserName;
  viewport: Viewport;
}

/** The page under `baseURL` as `path`, any other page as `url`. */
export function pageOf(
  url: string,
  baseURL: string | undefined,
): Pick<ScenarioConfig, "path" | "url"> {
  const path = baseURL ? relativeTo(baseURL, url) : null;
  return path === null ? { url } : { path };
}

function idFrom(url: string): string {
  return slug(new URL(url).pathname.replace(/\.html?$/, "").replace(/\/index$/, "/")) || "home";
}

export async function recordScenario(options: RecordScenarioOptions): Promise<Recording> {
  const config =
    options.config ?? resolveConfig({ scenarios: [{ id: "recording", url: options.url }] });
  const viewport: Viewport = {
    ...resolveViewports(config)[0]!,
    ...(options.viewport ? { ...options.viewport, name: "default" } : {}),
  };
  const baseURL = effectiveBaseURL(config);
  const builder = new StepBuilder({
    ...(baseURL ? { baseURL } : {}),
    ...(options.onEvent ? { onEvent: options.onEvent } : {}),
  });
  const browser =
    options.browser ??
    (await launchBrowser(config, {
      ...(options.browserName ? { browserName: options.browserName } : {}),
      headless: options.headless ?? false,
      // With a signal, Ctrl+C is the caller's: what was recorded so far is still returned.
      ...(options.signal ? { handleSignals: false } : {}),
    }));
  let page: Page | null = null;
  const context = await newAgentContext(
    browser,
    config,
    viewport,
    options.rootDir ?? process.cwd(),
    async (c) => {
      await c.exposeBinding(BINDING, (source, payload: unknown) => {
        if (source.page !== page) return;
        const message = parseRecorderMessage(payload);
        if (!message) return;
        // A frame inside the page may only say that it was used.
        if (source.frame !== page.mainFrame() && message.type !== "note") return;
        builder.add(message);
      });
    },
  ).catch(async (error: unknown) => {
    if (!options.browser) await browser.close().catch(() => undefined);
    throw error;
  });
  try {
    const recorder: RecorderOptions = {
      binding: BINDING,
      motionprIdAttribute: config.identity.attribute,
      testIdAttribute: config.identity.testIdAttribute,
      settleTimeout: config.capture.waitForAnimationsTimeout,
      settleTime: config.capture.settleTime,
    };
    await context.addInitScript({ content: RECORDER_SOURCE });
    await context.addInitScript({
      content: `window.__MOTIONPR_RECORDER__ && window.__MOTIONPR_RECORDER__.start(${JSON.stringify(recorder)});`,
    });
    const main = await context.newPage();
    page = main;
    main.setDefaultTimeout(config.capture.actionTimeout);
    context.on("page", (other) => {
      if (other !== main)
        builder.note(
          "POPUP",
          "The page opened another tab or window. A scenario stays in one page: what happened in the other was not recorded.",
        );
    });
    const ended = new Promise<void>((resolve) => {
      main.once("close", () => resolve());
      browser.once("disconnected", () => resolve());
      if (options.signal?.aborted) resolve();
      options.signal?.addEventListener("abort", () => resolve(), { once: true });
    });
    try {
      await main.goto(options.url, { timeout: config.capture.navigationTimeout });
    } catch (error) {
      if (main.isClosed() || options.signal?.aborted)
        throw new MotionprError("ABORTED", "The recording ended before the page had loaded.");
      throw new MotionprError(
        "RECORD_FAILED",
        `Could not open ${options.url}: ${error instanceof Error ? error.message.split("\n")[0] : String(error)}`,
        { hint: "Start the app first, and check the URL." },
      );
    }
    if (options.drive) {
      await Promise.race([options.drive(main), ended]);
    } else await Promise.race([ended, ...(options.until ? [options.until] : [])]);
    if (!main.isClosed() && !options.signal?.aborted && browser.isConnected())
      await main
        .evaluate((ms) => {
          const api = (window as unknown as { __MOTIONPR_RECORDER__?: RecorderApi })
            .__MOTIONPR_RECORDER__;
          return api?.flush(ms);
        }, FLUSH_MS)
        .catch(() => undefined);
    builder.finish();
    return {
      scenario: {
        id: options.id ?? idFrom(options.url),
        ...pageOf(options.url, baseURL),
        steps: builder.steps,
      },
      secrets: builder.secrets,
      notes: builder.notes,
      browser: browserNameOf(browser),
      viewport,
    };
  } finally {
    await context.close().catch(() => undefined);
    if (!options.browser) await browser.close().catch(() => undefined);
  }
}
