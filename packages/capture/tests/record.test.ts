import { stripTypeScriptTypes } from "node:module";
import { describe, expect, it } from "vitest";
import { joinUrl, resolveConfig, type Step } from "@motionpr/core";
import type {
  RecordedMotion,
  RecordedTarget,
  RecorderMessage,
} from "../src/agent/recorder-messages.ts";
import { parseRecorderMessage } from "../src/record/messages.ts";
import { configSource, scenarioSource, scenariosSource } from "../src/record/source.ts";
import {
  MAX_RECORDED_STEPS,
  StepBuilder,
  isPressable,
  relativeTo,
  slug,
  type RecorderEvent,
} from "../src/record/steps.ts";
import { storybookBase, storyEntries } from "../src/record/storybook.ts";

const target = (selector: string, over: Partial<RecordedTarget> = {}): RecordedTarget => ({
  selector,
  confidence: "high",
  name: null,
  tag: "button",
  ...over,
});
const motion = (animations = 1, over: Partial<RecordedMotion> = {}): RecordedMotion => ({
  animations,
  endless: 0,
  scroll: 0,
  pixels: 0,
  elements: [],
  settled: true,
  ...over,
});
const none = motion(0);
const open: RecorderMessage = { type: "document", url: "http://localhost:3000/" };
const loaded = (m = none, marks: string[] = []): RecorderMessage => ({
  type: "loaded",
  motion: m,
  marks,
});
const click = (
  t: RecordedTarget,
  over: Partial<Extract<RecorderMessage, { type: "click" }>> = {},
): RecorderMessage => ({ type: "click", target: t, button: "left", clickCount: 1, ...over });
const settled = (m = motion()): RecorderMessage => ({ type: "settled", motion: m });
const menu = target('role=button[name="Open menu"]', { name: "Open menu" });

function record(messages: RecorderMessage[], baseURL?: string) {
  const events: RecorderEvent[] = [];
  const builder = new StepBuilder({
    ...(baseURL ? { baseURL } : {}),
    onEvent: (e) => events.push(e),
  });
  for (const m of messages) builder.add(m);
  builder.finish();
  return { steps: builder.steps, notes: builder.notes, secrets: builder.secrets, events };
}

describe("StepBuilder", () => {
  it("adds a checkpoint after an action that moved something, and none after one that did not", () => {
    const { steps, notes } = record([
      open,
      loaded(),
      click(menu),
      settled(),
      click(target("#count", { name: "Count" })),
      settled(none),
    ]);
    expect(steps).toEqual([
      { type: "click", selector: 'role=button[name="Open menu"]' },
      { type: "waitForAnimations" },
      { type: "capture", label: "open-menu" },
      { type: "click", selector: "#count" },
    ]);
    expect(notes).toEqual([]);
  });

  it("captures motion that plays on load, and labels stay unique", () => {
    const { steps } = record([
      open,
      loaded(motion()),
      click(menu),
      settled(),
      click(menu),
      settled(),
    ]);
    expect(steps.filter((s) => s.type === "capture").map((s) => s.label)).toEqual([
      "load",
      "open-menu",
      "open-menu-2",
    ]);
  });

  it("gives actions in quick succession one checkpoint, as they share their motion", () => {
    const { steps } = record([open, loaded(), click(menu), click(target("#item")), settled()]);
    expect(steps.map((s) => s.type)).toEqual(["click", "click", "waitForAnimations", "capture"]);
  });

  it("gives the last action its checkpoint when the window closes before motion ends", () => {
    const { steps } = record([open, loaded(), click(menu)]);
    expect(steps.at(-1)).toEqual({ type: "capture", label: "open-menu" });
  });

  it("captures the page once when nothing moved", () => {
    const { steps, notes } = record([open, loaded(), click(menu), settled(none)]);
    expect(steps.at(-1)).toEqual({ type: "capture", label: "final" });
    expect(notes.map((n) => n.code)).toEqual(["NO_MOTION"]);
  });

  it("merges the clicks of a double click, also when the first one already moved something", () => {
    for (const between of [[settled(none)], [settled()], []])
      expect(
        record([open, loaded(), click(menu), ...between, click(menu, { clickCount: 2 }), settled()])
          .steps,
      ).toEqual([
        { type: "click", selector: menu.selector, clickCount: 2 },
        { type: "waitForAnimations" },
        { type: "capture", label: "open-menu" },
      ]);
  });

  it("keeps the last value of a field, with a checkpoint only where typing paused on motion", () => {
    const email = target("#email", { name: "Email", tag: "input" });
    const fill = (value: string): RecorderMessage => ({ type: "fill", target: email, value });
    const { steps } = record([
      open,
      loaded(),
      fill("a"),
      fill("ab"),
      settled(),
      fill("ab@c"),
      settled(none),
    ]);
    expect(steps).toEqual([
      { type: "fill", selector: "#email", value: "ab" },
      { type: "waitForAnimations" },
      { type: "capture", label: "fill-email" },
      { type: "fill", selector: "#email", value: "ab@c" },
    ]);
  });

  it("never holds a secret: it names an environment variable and says so once", () => {
    const password = target("#pw", { name: "Password", tag: "input" });
    const { steps, secrets, notes } = record([
      open,
      loaded(),
      { type: "fill", target: password, value: null },
      { type: "fill", target: password, value: null },
      settled(none),
    ]);
    expect(steps[0]).toEqual({ type: "fill", selector: "#pw", value: "" });
    expect(secrets).toEqual([{ step: 0, env: "MOTIONPR_PASSWORD" }]);
    expect(notes.filter((n) => n.code === "SECRET")).toHaveLength(1);
  });

  it("waits for an element that motion shows late, or for the timer behind it", () => {
    const appeared = target('[data-testid="toast"]');
    const late = (a: RecordedTarget | null): RecorderMessage[] => [
      open,
      loaded(),
      click(menu),
      settled(none),
      { type: "settled", motion: motion(), late: { after: 612, appeared: a } },
    ];
    expect(record(late(appeared)).steps.slice(1)).toEqual([
      { type: "waitFor", selector: '[data-testid="toast"]' },
      { type: "waitForAnimations" },
      { type: "capture", label: "open-menu" },
    ]);
    const timed = record(late(null));
    expect(timed.steps.slice(1, 3)).toEqual([
      { type: "wait", duration: 750 },
      { type: "waitForAnimations" },
    ]);
    expect(timed.notes).toMatchObject([{ code: "TIMED_MOTION", step: 1 }]);
  });

  it("follows a navigation the page makes by waiting for what only the new page has", () => {
    const link = target('role=link[name="Pricing"]', { name: "Pricing", tag: "a" });
    const next: RecorderMessage = { type: "document", url: "http://localhost:3000/pricing" };
    const leaving: RecorderMessage = {
      type: "leaving",
      after: 20,
      marks: ['[data-testid="nav"]'],
    };
    const arrived = loaded(motion(), ['[data-testid="nav"]', '[data-testid="plans"]']);
    const expected: Step[] = [
      { type: "click", selector: link.selector },
      { type: "waitFor", selector: '[data-testid="plans"]' },
      { type: "waitForAnimations" },
      { type: "capture", label: "pricing" },
    ];
    expect(record([open, loaded(), click(link), leaving, next, arrived]).steps).toEqual(expected);
    // The same after the click had settled: a form that answers before it navigates.
    const slow = { ...leaving, after: 900 };
    expect(record([open, loaded(), click(link), settled(none), slow, next, arrived]).steps).toEqual(
      expected,
    );
    // Nothing new to wait for: the time it took.
    expect(
      record([open, loaded(), click(link), settled(none), slow, next, loaded(none, [])]).steps[1],
    ).toEqual({ type: "wait", duration: 1200 });
  });

  it("records a navigation from the browser's own interface as a goto step", () => {
    const go = (url: string, baseURL?: string) =>
      record([open, loaded(), { type: "document", url }, loaded(motion())], baseURL).steps;
    expect(go("http://localhost:3000/pricing?x=1", "http://localhost:3000")).toEqual([
      { type: "goto", path: "/pricing?x=1" },
      { type: "waitForAnimations" },
      { type: "capture", label: "load-pricing" },
    ]);
    expect(go("http://other.test/a", "http://localhost:3000")[0]).toEqual({
      type: "goto",
      url: "http://other.test/a",
    });
  });

  it("waits for a wheel scroll to settle, whether or not it moved anything", () => {
    const wheel: RecorderMessage = {
      type: "wheel",
      target: target('[data-testid="list"]', { name: "list", tag: "div" }),
      deltaX: 0,
      deltaY: 200,
      steps: 4,
      interval: 16,
    };
    expect(record([open, loaded(), wheel, settled()]).steps).toEqual([
      { type: "wheel", selector: '[data-testid="list"]', deltaY: 200, steps: 4, interval: 16 },
      { type: "waitForScrollSettled" },
      { type: "capture", label: "scroll-list" },
    ]);
    expect(record([open, loaded(), wheel, settled(none)]).steps.map((s) => s.type)).toEqual([
      "wheel",
      "waitForScrollSettled",
      "capture",
    ]);
  });

  it("names what it cannot record, fragile selectors, unknown keys and unsettled motion", () => {
    const { notes, steps } = record([
      open,
      loaded(),
      { type: "note", code: "DRAG", detail: "#slider" },
      { type: "press", key: "MediaPlayPause" },
      click(target("body > div", { confidence: "low", tag: "div" })),
      settled(motion(1, { settled: false })),
    ]);
    expect(notes.map((n) => n.code)).toEqual([
      "DRAG",
      "UNKNOWN_KEY",
      "FRAGILE_SELECTOR",
      "NOT_SETTLED",
    ]);
    expect(steps[0]).toMatchObject({ type: "click", selector: "body > div" });
  });

  it("stops at a bounded number of steps", () => {
    const messages = Array.from({ length: MAX_RECORDED_STEPS + 50 }, () => click(menu));
    const { steps, notes } = record([open, loaded(), ...messages]);
    expect(steps.length).toBeLessThanOrEqual(MAX_RECORDED_STEPS + 2);
    expect(notes.filter((n) => n.code === "TOO_LONG")).toHaveLength(1);
  });

  it("makes scenarios the config schema accepts", () => {
    const { steps } = record([
      open,
      loaded(motion()),
      click(target("#x", { name: "日本語", tag: "button" }), { button: "right" }),
      settled(),
      click(target("canvas", { tag: "canvas" }), { position: { x: 3, y: 4 } }),
      settled(),
      { type: "hover", target: target("#y", { name: "…", tag: "li" }), motion: motion() },
      { type: "press", key: "ControlOrMeta+k" },
      settled(),
    ]);
    const config = resolveConfig({
      baseURL: "http://localhost",
      scenarios: [{ id: "recorded", steps }],
    });
    expect(config.scenarios[0]!.steps).toHaveLength(steps.length);
    expect(steps.filter((s) => s.type === "capture").map((s) => s.label)).toEqual([
      "load",
      "click-button",
      "click-canvas",
      "hover-li",
      "press-k",
    ]);
  });
});

describe("recorder helpers", () => {
  it("makes labels from any text", () => {
    expect(slug("Open menu…")).toBe("open-menu");
    expect(slug("  Réglages & café ")).toBe("reglages-cafe");
    expect(slug("日本語")).toBe("");
    expect(slug("x".repeat(60))).toHaveLength(40);
  });

  it("accepts the keys Playwright can press", () => {
    for (const key of [
      "Enter",
      "Shift+Tab",
      "ControlOrMeta+k",
      "?",
      "+",
      "Alt+KeyK",
      "F2",
      "Space",
    ])
      expect(isPressable(key), key).toBe(true);
    for (const key of ["é", "MediaPlayPause", "Shift+", "", "F99", "ab"])
      expect(isPressable(key), key).toBe(false);
  });

  it("gives paths that lead back to the same page, or none", () => {
    const pages = [
      ["http://a.test", "http://a.test/", "/"],
      ["http://a.test/app", "http://a.test/app/x/y?q=1#top", "/x/y?q=1#top"],
      ["http://a.test/app/", "http://a.test/app", "/"],
      ["http://a.test/app", "http://a.test/application", null],
      ["http://a.test", "https://a.test/", null],
    ] as const;
    for (const [base, url, path] of pages) {
      expect(relativeTo(base, url), url).toBe(path);
      if (path)
        expect(new URL(joinUrl(base, path)).pathname.replace(/\/$/, "")).toBe(
          new URL(url).pathname.replace(/\/$/, ""),
        );
    }
  });

  it("drops messages that are not the recorder's", () => {
    expect(parseRecorderMessage(open)).toEqual(open);
    for (const bad of [
      null,
      "click",
      { type: "eval", code: "1" },
      { type: "document", url: "javascript:alert(1)" },
      { type: "document", url: "file:///etc/passwd" },
      { type: "click", target: { selector: "" } },
      { type: "press", key: "x".repeat(100) },
      { type: "fill", target: target("#a"), value: "x".repeat(20_000) },
      { type: "wheel", target: null, deltaX: 0, deltaY: Number.NaN, steps: 1, interval: 1 },
      { type: "loaded", motion: motion(), marks: Array(1000).fill("x") },
    ])
      expect(parseRecorderMessage(bad), JSON.stringify(bad)?.slice(0, 60)).toBeNull();
  });
});

describe("recorded source", () => {
  // Text from the page ends up in a file that Node runs: none of it may end its string.
  const hostile = [
    `"]; process.exit(1); //`,
    "`${process.env.HOME}`",
    `'); require("fs") //`,
    `both ' and " quotes`,
    "back\\slash \\\" and \\'",
    "line\nbreak \u2028 \u2029 \u0000 */ <!--",
  ];
  const scenario = {
    id: "hostile",
    name: hostile.join(" "),
    path: "/",
    steps: [
      ...hostile.map((selector): Step => ({ type: "click", selector })),
      { type: "fill" as const, selector: "#pw", value: "" },
      { type: "capture" as const, label: "final" },
    ],
  };
  const load = async (code: string) => {
    const url = `data:text/javascript,${encodeURIComponent(stripTypeScriptTypes(code))}`;
    return ((await import(/* @vite-ignore */ url)) as { default: unknown }).default;
  };

  it("loads back as exactly the recorded scenario, whatever the page's text", async () => {
    const list = [{ scenario, secrets: [{ step: hostile.length, env: "MOTIONPR_TEST_PW" }] }];
    process.env.MOTIONPR_TEST_PW = 'se"cret';
    try {
      const expected = structuredClone(scenario);
      (expected.steps[hostile.length] as { value: string }).value = 'se"cret';
      for (const format of ["ts", "js"] as const)
        expect(await load(scenariosSource(list, format)), format).toEqual([expected]);
    } finally {
      delete process.env.MOTIONPR_TEST_PW;
    }
    expect(JSON.parse(scenariosSource(list, "json"))).toEqual([scenario]);
  });

  it("writes a whole config for a project without one", () => {
    const source = configSource([{ scenario: { id: "a", path: "/", steps: [] } }], {
      baseURL: "http://localhost:6006",
      viewport: { width: 390, height: 844 },
      format: "ts",
    });
    expect(source).toContain('import { defineConfig } from "@erenthedeveloper0/motionpr";');
    expect(source).toContain("browser: { viewport: { width: 390, height: 844 } },");
    expect(source).toContain('baseURL: "http://localhost:6006",');
  });

  it("reads selectors best: single quotes around double ones", () => {
    expect(
      scenarioSource({
        scenario: { id: "a", steps: [{ type: "click", selector: 'role=tab[name="A"]' }] },
      }),
    ).toContain(`{ type: "click", selector: 'role=tab[name="A"]' },`);
  });
});

describe("Storybook index", () => {
  it("finds the Storybook behind any of its URLs", () => {
    for (const url of [
      "http://localhost:6006",
      "http://localhost:6006/?path=/story/a--b",
      "http://localhost:6006/iframe.html?id=a--b&viewMode=story",
      "http://localhost:6006/index.json",
    ])
      expect(storybookBase(url)).toBe("http://localhost:6006/");
    expect(storybookBase("https://x.test/ui/index.html")).toBe("https://x.test/ui/");
  });

  it("reads index.json and stories.json, leaving out docs, tests and broken entries", () => {
    const entries = {
      "a--one": { type: "story", id: "a--one", title: "A", name: "One" },
      "a--docs": { type: "docs", id: "a--docs", title: "A", name: "Docs" },
      "a--one:test": { type: "story", subtype: "test", id: "a--one:test", title: "A", name: "t" },
      "a--日本": { type: "story", id: "a--日本", title: "A\u001b[31m", name: "日本" },
      bad: { type: "story", id: "../x?y" },
      worse: null,
    };
    expect(storyEntries({ v: 5, entries })).toEqual([
      { id: "a--one", title: "A", name: "One" },
      { id: "a--日本", title: "A [31m", name: "日本" },
    ]);
    expect(
      storyEntries({
        v: 3,
        stories: {
          "b--x": { id: "b--x", kind: "B", story: "X", parameters: { docsOnly: false } },
          "b--page": { id: "b--page", title: "B", name: "Page", parameters: { docsOnly: true } },
        },
      }),
    ).toEqual([{ id: "b--x", title: "B", name: "X" }]);
    for (const junk of [null, 1, {}, { entries: 3 }, []]) expect(storyEntries(junk)).toEqual([]);
  });
});
