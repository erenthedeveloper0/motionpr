/**
 * The scenario recorder in a real browser: Playwright uses the page as a person would, and the
 * recording is replayed by a capture, which must find the same motion at the same checkpoints.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import type { Browser, Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { resolveConfig, type MotionprConfig, type ScenarioConfig, type Step } from "@motionpr/core";
import { launchBrowser } from "../src/browser.ts";
import { recordScenario, type Recording } from "../src/record/record.ts";
import type { RecorderEvent } from "../src/record/steps.ts";
import { storybookScenarios } from "../src/record/storybook.ts";
import { runCapture } from "../src/runner.ts";
import { TEST_BROWSER } from "./helpers/browser.ts";
import { serveDirectory, type StaticServer } from "./helpers/static-server.ts";

const fixtures = fileURLToPath(new URL("./fixtures", import.meta.url));
let server: StaticServer;
let browser: Browser;
let dir: string;

const config = (scenarios: ScenarioConfig[] = [{ id: "x" }], over: Partial<MotionprConfig> = {}) =>
  resolveConfig({
    baseURL: server.url,
    browser: { viewport: { width: 900, height: 700 } },
    capture: { samples: 3, frames: { enabled: false } },
    scenarios,
    ...over,
  });

beforeAll(async () => {
  server = await serveDirectory(fixtures);
  browser = await launchBrowser(resolveConfig({ baseURL: server.url, scenarios: [{ id: "x" }] }), {
    browserName: TEST_BROWSER,
  });
  dir = await mkdtemp(join(tmpdir(), "motionpr-record-test-"));
});
afterAll(async () => {
  await browser.close();
  await server.close();
  await rm(dir, { recursive: true, force: true });
});

interface Recorded extends Recording {
  events: RecorderEvent[];
  /** Label → things that moved, as the recorder counted them. */
  moved: Record<string, number>;
}

/** Waits until the recorder has reported this many checkpoints: a person waits for motion too. */
type Until = (checkpoints: number) => Promise<void>;

async function record(
  path: string,
  drive: (page: Page, until: Until) => Promise<void>,
  over: Partial<MotionprConfig> = {},
): Promise<Recorded> {
  const events: RecorderEvent[] = [];
  const recording = await recordScenario({
    url: server.url + path,
    config: config(undefined, over),
    browser,
    onEvent: (e) => events.push(e),
    drive: (page) =>
      drive(page, (n) =>
        expect
          .poll(() => events.filter((e) => e.type === "capture").length, { timeout: 15_000 })
          .toBeGreaterThanOrEqual(n),
      ),
  });
  const moved: Record<string, number> = {};
  for (const e of events)
    if (e.type === "capture")
      moved[e.label] = e.motion.animations + e.motion.scroll + e.motion.pixels;
  return { ...recording, events, moved };
}

let replays = 0;
async function replay(scenario: ScenarioConfig) {
  const { bundle } = await runCapture({
    config: config([scenario]),
    rootDir: fixtures,
    outputDir: join(dir, `replay-${++replays}`),
    browser,
  });
  const result = bundle.scenarios[0]!;
  expect(result.error?.message).toBeUndefined();
  return Object.fromEntries(
    result.checkpoints.map((c) => [c.label, c.animations.length + c.scrollMotion.length]),
  );
}

const types = (steps: readonly Step[] | undefined) => (steps ?? []).map((s) => s.type);

describe(`recordScenario (${TEST_BROWSER})`, () => {
  it("records clicks, keys and hovers, and a capture finds the same motion", async () => {
    const r = await record("/record.html", async (page, until) => {
      await page.getByText("Open menu").click();
      await until(1);
      await page.keyboard.press("Escape");
      await until(2);
      // The corner of each card: how far down its button reaches depends on the system's fonts.
      await page.mouse.move(150, 290);
      await until(3);
      await page.mouse.move(310, 290);
      await until(4);
      await page.keyboard.press("ControlOrMeta+k");
      await until(5);
    });
    expect(r.scenario).toEqual({
      id: "record",
      path: "/record.html",
      steps: [
        { type: "click", selector: 'role=button[name="Open menu"]' },
        { type: "waitForAnimations" },
        { type: "capture", label: "open-menu" },
        { type: "press", key: "Escape" },
        { type: "waitForAnimations" },
        { type: "capture", label: "press-escape" },
        { type: "hover", selector: '[data-testid="card-1"]' },
        { type: "waitForAnimations" },
        { type: "capture", label: "hover-card-1" },
        { type: "hover", selector: '[data-testid="card-2"]' },
        { type: "waitForAnimations" },
        { type: "capture", label: "hover-card-2" },
        { type: "press", key: "ControlOrMeta+k" },
        { type: "waitForAnimations" },
        { type: "capture", label: "press-k" },
      ],
    });
    expect(r.notes).toEqual([]);
    expect(await replay(r.scenario)).toEqual(r.moved);
  });

  it("records a double click, a repeated button by its card, and no checkpoint without motion", async () => {
    const r = await record("/record.html", async (page, until) => {
      await page.getByText("Zoom").dblclick();
      await until(1);
      await page.getByTestId("card-2").getByRole("button").click();
      await until(2);
      await page.getByText("Count").click();
    });
    const clicks = r.scenario.steps!.filter((s) => s.type === "click");
    expect(clicks).toEqual([
      { type: "click", selector: 'role=button[name="Zoom"]', clickCount: 2 },
      { type: "click", selector: '[data-testid="card-2"] >> role=button[name="Add"]' },
      { type: "click", selector: 'role=button[name="Count"]' },
    ]);
    expect(r.moved.zoom).toBe(1);
    expect(await replay(r.scenario)).toMatchObject({ zoom: 1 });
  });

  it("records typing as one fill, and never takes a password out of the page", async () => {
    const r = await record("/record.html", async (page, until) => {
      await page.locator("#email").click();
      await page.keyboard.type("abc");
      await until(1);
      await page.locator("#pw").click();
      await page.keyboard.type("hunter2");
    });
    const fills = r.scenario.steps!.filter((s) => s.type === "fill");
    expect(fills).toEqual([
      { type: "fill", selector: 'role=textbox[name="Email"]', value: "abc" },
      { type: "fill", selector: "#pw", value: "" },
    ]);
    expect(r.secrets.map((s) => s.env)).toEqual(["MOTIONPR_PASSWORD"]);
    expect(r.scenario.steps![r.secrets[0]!.step]).toBe(fills[1]);
    expect(JSON.stringify(r)).not.toContain("hunter2");
    expect(r.moved["fill-email"]).toBeGreaterThan(0);
  });

  it("records the wheel over a scroll container and over the page", async () => {
    const r = await record("/record.html", async (page, until) => {
      await page.mouse.move(740, 380);
      await page.mouse.wheel(0, 200);
      await until(1);
      await page.mouse.move(700, 600);
      for (let i = 0; i < 4; i++) await page.mouse.wheel(0, 50);
      await until(2);
    });
    const wheels = r.scenario.steps!.filter((s) => s.type === "wheel");
    expect(wheels).toMatchObject([
      { selector: '[data-testid="list"]', deltaY: 200 },
      { deltaY: 200 },
    ]);
    expect(wheels[1]).not.toHaveProperty("selector");
    expect(types(r.scenario.steps)).toEqual([
      "wheel",
      "waitForScrollSettled",
      "capture",
      "wheel",
      "waitForScrollSettled",
      "capture",
    ]);
    expect(await replay(r.scenario)).toMatchObject({ "scroll-list": 1, scroll: 1 });
  });

  it("waits for what a click shows much later, and for the page a link leads to", async () => {
    const r = await record("/record.html", async (page, until) => {
      await page.getByText("Save").click();
      await until(1);
      await page.getByText("Next page").click();
      await until(2);
    });
    expect(r.scenario.steps).toEqual([
      { type: "click", selector: 'role=button[name="Save"]' },
      { type: "waitFor", selector: '[data-testid="toast"]' },
      { type: "waitForAnimations" },
      { type: "capture", label: "save" },
      { type: "click", selector: 'role=link[name="Next page"]' },
      { type: "waitFor", selector: '[data-testid="hero"]' },
      { type: "waitForAnimations" },
      { type: "capture", label: "next-page" },
    ]);
    expect(await replay(r.scenario)).toEqual({ save: 1, "next-page": 1 });
  });

  it("does not end a click before a slow page that it leads to has answered", async () => {
    const r = await record("/record.html", async (page, until) => {
      const link = page.getByText("Next page");
      await link.evaluate((a: HTMLAnchorElement) => (a.href = "record-next.html?delay=900"));
      await link.click({ noWaitAfter: true });
      await until(1);
    });
    expect(r.scenario.steps).toEqual([
      { type: "click", selector: 'role=link[name="Next page"]' },
      { type: "waitFor", selector: '[data-testid="hero"]' },
      { type: "waitForAnimations" },
      { type: "capture", label: "next-page" },
    ]);
  });

  it("records another address as a goto, and motion on load as a checkpoint", async () => {
    const r = await record("/record.html", async (page, until) => {
      await page.getByText("Count").click();
      await expect.poll(() => page.evaluate("window.__MOTIONPR_AGENT__.pending().finite")).toBe(0);
      await page.waitForTimeout(400); // long enough for the recorder to call the click over
      await page.goto(`${server.url}/record-next.html`);
      await until(1);
    });
    expect(r.scenario.steps!.slice(1)).toEqual([
      { type: "goto", path: "/record-next.html" },
      { type: "waitForAnimations" },
      { type: "capture", label: "load-record-next-html" },
    ]);
    expect(await replay(r.scenario)).toEqual({ "load-record-next-html": 1 });
  });

  it("takes what moves in a canvas for motion when pixel motion is recorded, and only then", async () => {
    const capture = { samples: 3, frames: { enabled: false }, pixelMotion: true };
    const on = await record(
      "/pixels.html?scene=slide",
      async (page, until) => {
        await page.locator("html[data-ready]").waitFor({ state: "attached" });
        await page.getByTestId("go").click();
        await until(1);
      },
      { capture },
    );
    expect(on.scenario.steps).toEqual([
      { type: "click", selector: '[data-testid="go"]' },
      { type: "waitForAnimations" },
      { type: "capture", label: "go" },
    ]);
    expect(on.moved).toEqual({ go: 1 });
    const event = on.events.find((e) => e.type === "capture");
    expect(event).toMatchObject({
      motion: { animations: 0, scroll: 0, pixels: 1, elements: ["test-id:scene"] },
    });
    const off = await record("/pixels.html?scene=slide", async (page) => {
      await page.locator("html[data-ready]").waitFor({ state: "attached" });
      await page.getByTestId("go").click();
    });
    // Without it nothing moved: the recording ends with a capture of the page as it is.
    expect(off.moved).toEqual({});
    expect(types(off.scenario.steps)).toEqual(["click", "capture"]);
  });

  it("says what it has no step for: drags, options, clicks with a modifier, frames", async () => {
    const r = await record("/record.html", async (page) => {
      await page.mouse.move(700, 600);
      await page.mouse.down();
      await page.mouse.move(780, 640, { steps: 3 });
      await page.mouse.up();
      await page.getByText("Count").click({ modifiers: ["Shift"] });
      await page.locator("select").selectOption("Team");
      // selectOption() dispatches scripted events; a person's choice is a trusted change.
      await page.locator("select").focus();
      await page.keyboard.press("F");
    });
    const codes = r.notes.map((n) => n.code);
    expect(codes).toContain("DRAG");
    expect(codes).toContain("MODIFIER_CLICK");
    expect(r.scenario.steps!.some((s) => s.type === "click")).toBe(false);
  });

  it("is not misled by the page it records", async () => {
    let found: unknown;
    const r = await record("/record-hostile.html", async (page) => {
      found = await page.evaluate("window.found");
      await page.locator("#note").click();
      await page.keyboard.type("private words");
      await page.locator("#real").click();
      await page.frameLocator("iframe").getByText("In a frame").click();
    });
    // The binding is gone before page scripts run; the agent and the recorder only listen.
    expect(found).not.toContain("__motionprRecord");
    const steps = r.scenario.steps!;
    // One click and one fill by the user; none of the page's own scripted events.
    expect(steps.filter((s) => s.type === "click").map((s) => s.selector)).toEqual([
      "#note",
      'role=button[name="Real\\"]; process.exit(1) //"]',
    ]);
    expect(steps.filter((s) => s.type === "fill")).toEqual([
      { type: "fill", selector: "#note", value: "private words" },
    ]);
    expect(steps.some((s) => s.type === "press")).toBe(false);
    // Typed text is the step's value, never a name or a label.
    expect(
      steps
        .filter((s) => s.type === "capture")
        .map((s) => s.label)
        .join(),
    ).not.toMatch(/words/);
    expect(r.notes.map((n) => n.code)).toContain("IFRAME");
    await replay(r.scenario);
  });

  it("returns what was recorded when it is stopped, and says when the page cannot be opened", async () => {
    const stop = new AbortController();
    const stopped = recordScenario({
      url: `${server.url}/record.html`,
      config: config(),
      browser,
      signal: stop.signal,
      onEvent: (e) => {
        if (e.type === "capture") stop.abort();
      },
      drive: async (page) => {
        await page.getByText("Open menu").click();
        await new Promise(() => undefined); // a person who does not close the window
      },
    });
    expect((await stopped).scenario.steps!.at(-1)).toEqual({ type: "capture", label: "open-menu" });
    await expect(
      recordScenario({ url: "http://127.0.0.1:9/", browser, drive: async () => undefined }),
    ).rejects.toMatchObject({ code: "RECORD_FAILED" });
  });
});

describe(`recorded selectors (${TEST_BROWSER})`, () => {
  const html = `<!doctype html><style>.icon::before{content:"★"}.up{text-transform:uppercase}.off{display:none}</style>
    <button>Save   draft</button><button aria-label='Close "it"'>x</button>
    <button><svg width=10 height=10><title>Gear</title></svg></button>
    <button><img alt="Photo" width=10 height=10> edit<span class=off>hidden</span></button>
    <button class=icon>Star</button><button class=up>Loud</button><button><span>Two</span><span>words</span></button>
    <button><div>Block</div><div>text</div></button><button title="Tip"></button>
    <button aria-labelledby="l1 l2">z</button><span id=l1>From</span><span id=l2>labels</span>
    <a href="/pricing">Pricing</a><a href="/pricing">Pricing</a><a href="/about">About <b>us</b></a><a href="/a?x=1">Query</a>
    <ul><li data-testid=row>1<button>Del</button></li><li data-testid=row>2<button>Del</button></li><li data-testid=row3>3<button>Del</button></li></ul>
    <label>Name <input></label><label for=mail>Mail</label><input id=mail type=email>
    <input placeholder="Search…" type=search><input type=password id=pw><input type=password name=pw2>
    <label><input type=checkbox name=ok value=1> I agree</label>
    <label><input type=radio name=s value=s> S</label><label><input type=radio name=s value=m> M</label>
    <select aria-label=Plan><option>Free</select><textarea title=Notes></textarea><div role=tab tabindex=0>Tab one</div>
    <div contenteditable role=textbox>typed</div><div id=":r3:">react</div><p>para <em>deep</em></p><canvas></canvas>
    <input type=submit><input type=button value="Go!"><input type=range min=0 max=9><input type=number>
    <button aria-hidden=true>Save draft</button><button disabled>Off</button>
    <details><summary>More</summary><button>Inside</button></details><button>日本語</button><button>a\\b "q"</button>
    <x-card data-testid=c1></x-card><x-card data-testid=c2></x-card><x-solo></x-solo>
    <script>
      for (const [name, inner] of [['x-card','<button>Buy</button><i>i</i><slot></slot>'],['x-solo','<button>Only one</button>']])
        customElements.define(name, class extends HTMLElement { connectedCallback(){ this.attachShadow({mode:'open'}).innerHTML = inner; } });
    </script>`;

  it("each match exactly the element they were made for", async () => {
    const bundle = await build({
      stdin: {
        contents: `import { selectorFor } from "./src/agent/recorder-selectors.ts";
          window.selectorOf = (el) => selectorFor(el, { motionprIdAttribute: "data-motionpr-id", testIdAttribute: "data-testid" });`,
        resolveDir: fileURLToPath(new URL("..", import.meta.url)),
      },
      bundle: true,
      write: false,
      format: "iife",
    });
    const page = await browser.newPage();
    try {
      await page.setContent(html);
      await page.evaluate(bundle.outputFiles[0]!.text);
      const list = await page.evaluateHandle(`(() => {
        const out = [];
        const walk = (root) => { for (const el of root.querySelectorAll("*")) {
          if (["STYLE", "SCRIPT"].includes(el.tagName)) continue;
          out.push(el);
          if (el.shadowRoot) walk(el.shadowRoot);
        } };
        walk(document.body);
        return out;
      })()`);
      const wrong: string[] = [];
      const made: string[] = [];
      for (const handle of (await list.getProperties()).values()) {
        const el = handle.asElement();
        if (!el) continue;
        const { selector } = await el.evaluate((e) =>
          (window as unknown as { selectorOf(e: unknown): { selector: string } }).selectorOf(e),
        );
        made.push(selector);
        const hits = await page.locator(selector).elementHandles();
        if (hits.length !== 1 || !(await el.evaluate((e, other) => e === other, hits[0]!)))
          wrong.push(`${selector} (${hits.length})`);
      }
      expect(wrong).toEqual([]);
      expect(made.length).toBeGreaterThan(60);
      for (const selector of [
        'role=button[name="Save draft"]',
        'role=button[name="Close \\"it\\""]',
        'role=button[name="Gear"]',
        'role=button[name="From labels"]',
        'role=textbox[name="Mail"]',
        'role=radio[name="M"]',
        '[data-testid="row3"] >> role=button[name="Del"]',
        '[data-testid="c2"] >> role=button[name="Buy"]',
        'role=button[name="Only one"]',
      ])
        expect(made).toContain(selector);
    } finally {
      await page.close();
    }
  });
});

describe(`storybookScenarios (${TEST_BROWSER})`, () => {
  it("makes a scenario of every story with motion, its play function included", async () => {
    const seen: string[] = [];
    const result = await storybookScenarios({
      url: `${server.url}/storybook/?path=/story/panel--opens`,
      config: config(),
      browser,
      onStory: (s, i, total) => seen.push(`${i + 1}/${total} ${s.id}`),
    });
    expect(result.url).toBe(`${server.url}/storybook/`);
    expect(result.stories.map((s) => [s.id, s.status, s.moving])).toEqual([
      // Storybook's own spinner is not the story's motion.
      ["panel--still", "still", 0],
      ["panel--opens", "motion", 2],
      ["panel--breaks", "failed", 0],
      ["panel--gone", "failed", 0],
    ]);
    expect(result.stories[2]!.error).toContain("expected 1 to be 2");
    expect(result.stories[3]!.error).toContain("no such story");
    expect(seen).toHaveLength(4);
    expect(result.scenarios).toEqual([
      {
        id: "panel--opens",
        name: "Panel › Opens",
        path: "/storybook/iframe.html?id=panel--opens&viewMode=story",
        steps: [
          { type: "waitForStory" },
          { type: "waitForAnimations" },
          { type: "capture", label: "story" },
        ],
      },
    ]);
    expect(await replay(result.scenarios[0]!)).toEqual({ story: 2 });
  });

  it("filters stories, keeps still ones when asked, and explains what it cannot find", async () => {
    const url = `${server.url}/storybook`;
    const still = await storybookScenarios({
      url: `${url}/`,
      stories: ["*--still"],
      still: true,
      browser,
    });
    expect(still.scenarios.map((s) => s.url)).toEqual([
      `${url}/iframe.html?id=panel--still&viewMode=story`,
    ]);
    await expect(
      storybookScenarios({ url: `${url}/`, stories: ["nope"], browser }),
    ).rejects.toThrow(/No story matches nope/);
    await expect(storybookScenarios({ url: server.url, browser })).rejects.toMatchObject({
      code: "RECORD_FAILED",
    });
  });

  it("waitForStory fails on a page that is not a story", async () => {
    const { bundle } = await runCapture({
      config: config([
        {
          id: "plain",
          path: "/record-next.html",
          steps: [{ type: "waitForStory", timeout: 200 }],
        },
      ]),
      rootDir: fixtures,
      outputDir: join(dir, "not-a-story"),
      browser,
    });
    expect(bundle.scenarios[0]!.status).toBe("failed");
    expect(bundle.scenarios[0]!.error?.message).toContain("not a Storybook story");
  });
});
