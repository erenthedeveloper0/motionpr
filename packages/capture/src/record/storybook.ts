/**
 * Scenarios from a Storybook: every story becomes one, without writing it. A story that has a
 * `play` function plays it by itself when it opens, so the scenario only waits for the story and
 * records what moved.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Browser } from "playwright-core";
import {
  MotionprError,
  effectiveBaseURL,
  resolveConfig,
  sanitizeLabel,
  type BrowserName,
  type ResolvedConfig,
  type ScenarioConfig,
} from "@motionpr/core";
import { runCapture } from "../runner.ts";
import { pageOf } from "./record.ts";

export interface StorybookOptions {
  /** Where the Storybook is served: its start page, a story's page, or the folder's URL. */
  url: string;
  /** Ids or titles to take, with `*` globs (default: all). */
  stories?: readonly string[];
  /** Keep stories in which nothing moves (default: leave them out). */
  still?: boolean;
  /**
   * The project's config: its browser settings and adapters apply, and the scenarios' paths are
   * relative to its `baseURL` when the Storybook is under it (absolute URLs otherwise).
   */
  config?: ResolvedConfig;
  rootDir?: string;
  browserName?: BrowserName;
  browser?: Browser;
  headless?: boolean;
  /** Stories opened at the same time (default 4). */
  workers?: number;
  signal?: AbortSignal;
  onStory?: (story: StorybookStory, index: number, total: number) => void;
}

export interface StorybookStory {
  id: string;
  /** `Components/Menu › Opens`. */
  title: string;
  /** `motion`, `still` (left out unless asked for), or `failed` (left out). */
  status: "motion" | "still" | "failed";
  /** Animations, scrollers and moving pictures the story showed. */
  moving: number;
  error?: string;
}

export interface StorybookScenarios {
  /** The Storybook's base URL. */
  url: string;
  scenarios: ScenarioConfig[];
  /** Every story that was opened, in Storybook's order. */
  stories: StorybookStory[];
}

interface IndexEntry {
  id: string;
  title: string;
  name: string;
}

/** The folder a Storybook is served from, given any of its URLs. */
export function storybookBase(url: string): string {
  const base = new URL(url);
  base.search = "";
  base.hash = "";
  base.pathname = base.pathname.replace(/[^/]*\.(html|json)$/, "");
  if (!base.pathname.endsWith("/")) base.pathname += "/";
  return base.href;
}

/** Stories of an `index.json` (Storybook 7 and later) or `stories.json` (6.4 and 6.5). */
export function storyEntries(index: unknown): IndexEntry[] {
  const root = index as { entries?: unknown; stories?: unknown } | null;
  const list = root && typeof root === "object" ? (root.entries ?? root.stories) : null;
  if (!list || typeof list !== "object") return [];
  const out: IndexEntry[] = [];
  for (const entry of Object.values(list) as Record<string, unknown>[]) {
    if (!entry || typeof entry !== "object") continue;
    // Documentation pages, and the tests Storybook 10 lists beside their story.
    if (entry.type !== undefined && entry.type !== "story") continue;
    if (entry.subtype !== undefined && entry.subtype !== "story") continue;
    if ((entry.parameters as { docsOnly?: unknown } | undefined)?.docsOnly) continue;
    if (typeof entry.id !== "string" || !/^[^\s&#?/\\]{1,300}$/u.test(entry.id)) continue;
    const text = (v: unknown, or: string) =>
      (typeof v === "string" ? sanitizeLabel(v, 200) : undefined) ?? or;
    out.push({
      id: entry.id,
      title: text(entry.title, text(entry.kind, entry.id)),
      name: text(entry.name, text(entry.story, entry.id)),
    });
  }
  return out;
}

async function fetchStories(base: string, signal?: AbortSignal): Promise<IndexEntry[]> {
  let problem = "no index.json or stories.json";
  for (const file of ["index.json", "stories.json"]) {
    try {
      const response = await fetch(new URL(file, base), {
        signal: AbortSignal.any([AbortSignal.timeout(15_000), ...(signal ? [signal] : [])]),
      });
      if (!response.ok) {
        problem = `${file} answered ${response.status}`;
        continue;
      }
      const entries = storyEntries(await response.json());
      if (entries.length) return entries;
      problem = `${file} lists no story`;
    } catch (error) {
      problem = error instanceof Error ? error.message : String(error);
    }
  }
  throw new MotionprError("RECORD_FAILED", `No Storybook found at ${base} (${problem}).`, {
    hint: "Start it (`npx storybook dev`), or serve the folder `storybook build` writes, and pass its URL.",
  });
}

function storyFilter(patterns: readonly string[]): (story: IndexEntry) => boolean {
  if (!patterns.length) return () => true;
  const tests = patterns.map(
    (p) =>
      new RegExp(
        `^${p
          .split("*")
          .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
          .join(".*")}$`,
        "i",
      ),
  );
  return (s) =>
    tests.some((t) => t.test(s.id) || t.test(s.title) || t.test(`${s.title}/${s.name}`));
}

/** The scenario id of a story: its id, made unique when two are equal after shortening. */
function scenarioId(id: string, used: Set<string>): string {
  const base = id
    .replace(/[^a-zA-Z0-9_.-]+/g, "-")
    .replace(/^[^a-zA-Z0-9]+/, "")
    .slice(0, 76);
  let out = base || "story";
  for (let n = 2; used.has(out); n++) out = `${base || "story"}-${n}`;
  used.add(out);
  return out;
}

export async function storybookScenarios(options: StorybookOptions): Promise<StorybookScenarios> {
  const base = storybookBase(options.url);
  const given = options.config ?? resolveConfig({ scenarios: [{ id: "storybook", url: base }] });
  const found = await fetchStories(base, options.signal);
  const entries = found.filter(storyFilter(options.stories ?? []));
  if (!entries.length)
    throw new MotionprError(
      "SCENARIO_NOT_FOUND",
      `No story matches ${(options.stories ?? []).join(", ")}.`,
      {
        hint: `Stories: ${found
          .slice(0, 12)
          .map((s) => s.id)
          .join(", ")}${found.length > 12 ? `, and ${found.length - 12} more` : ""}`,
      },
    );
  const used = new Set<string>();
  const baseURL = effectiveBaseURL(given);
  const planned = entries.map((story) => ({
    story,
    scenario: {
      id: scenarioId(story.id, used),
      name: `${story.title} › ${story.name}`,
      ...pageOf(
        new URL(`iframe.html?id=${encodeURIComponent(story.id)}&viewMode=story`, base).href,
        baseURL,
      ),
      steps: [
        { type: "waitForStory" as const },
        { type: "waitForAnimations" as const },
        { type: "capture" as const, label: "story" },
      ],
    } satisfies ScenarioConfig,
  }));

  // One quick capture tells which stories move and whether they run at all.
  const config = resolveConfig({
    ...(baseURL ? { baseURL } : {}),
    browser: given.browser,
    capture: { ...given.capture, frames: { enabled: false }, samples: 2 },
    identity: given.identity,
    ignore: given.ignore,
    adapters: given.adapters.map((a) => ({ ...a, required: false })),
    scenarios: planned.map((p) => p.scenario),
  });
  const dir = await mkdtemp(join(tmpdir(), "motionpr-storybook-"));
  try {
    const stories: StorybookStory[] = [];
    const { bundle } = await runCapture({
      config,
      rootDir: options.rootDir ?? process.cwd(),
      outputDir: dir,
      workers: options.workers ?? 4,
      viewports: [config.browser.viewports?.[0]?.name ?? "default"],
      ...(options.browserName ? { browserName: options.browserName } : {}),
      ...(options.browser ? { browser: options.browser } : {}),
      ...(options.headless === undefined ? {} : { headless: options.headless }),
      ...(options.signal ? { signal: options.signal } : {}),
    });
    const results = new Map(bundle.scenarios.map((s) => [s.id, s]));
    const scenarios: ScenarioConfig[] = [];
    for (const { story, scenario } of planned) {
      const result = results.get(scenario.id);
      const moving = (result?.checkpoints ?? []).reduce(
        (n, c) =>
          n +
          c.animations.length +
          c.scrollMotion.length +
          (c.pixelMotion ?? []).filter((p) => p.samples.length > 0).length,
        0,
      );
      const status =
        !result || result.status !== "passed" ? "failed" : moving > 0 ? "motion" : "still";
      const entry: StorybookStory = {
        id: story.id,
        title: scenario.name,
        status,
        moving,
        ...(status === "failed"
          ? { error: result?.error?.message ?? "The story did not run." }
          : {}),
      };
      stories.push(entry);
      options.onStory?.(entry, stories.length - 1, planned.length);
      if (status === "motion" || (status === "still" && options.still)) scenarios.push(scenario);
    }
    return { url: base, scenarios, stories };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
