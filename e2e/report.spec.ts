import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import {
  accessibilityConfigSchema,
  budgetsConfigSchema,
  comparisonConfigSchema,
  serializeJsonForHtml,
  type PixelMotionRecord,
  type ReportData,
} from "@motionpr/core";
import { auditReducedMotion, checkBudgets, comparePixelRecords } from "@motionpr/comparison";

const REPORT = pathToFileURL(resolve(".tmp/e2e/report/index.html")).href;

async function open(page: Page) {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(REPORT);
  await expect(page.getByRole("navigation", { name: "Scenarios" })).toBeVisible();
  return errors;
}

const playhead = (page: Page) => page.getByLabel("Playhead time");

test("loads offline from file:// with no errors and no network", async ({ page }) => {
  const requests: string[] = [];
  page.on("request", (r) => {
    if (
      !r.url().startsWith("file:") &&
      !r.url().startsWith("data:") &&
      !r.url().startsWith("blob:")
    )
      requests.push(r.url());
  });
  const errors = await open(page);
  await expect(page.getByText("Regression")).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Scenarios" }).getByRole("button")).toHaveCount(
    12,
  ); // 11 scenarios + 1 checkpoint of the selected one
  expect(errors).toEqual([]);
  expect(requests).toEqual([]);
});

test("selects scenarios and checkpoints", async ({ page }) => {
  await open(page);
  await page.getByRole("button", { name: /Navigation menu opens and closes/ }).click();
  await expect(page.getByRole("button", { name: "closed" })).toBeVisible();
  await page.getByRole("button", { name: "closed" }).click();
  await expect(page.getByRole("button", { name: "closed" })).toHaveAttribute(
    "aria-current",
    "true",
  );
});

test("plays, pauses, steps and scrubs in sync", async ({ page }) => {
  await open(page);
  await page.getByRole("button", { name: /Navigation menu opens and closes/ }).click();
  await expect(playhead(page)).toHaveText("00.000");
  await page.getByRole("button", { name: "Next frame" }).click();
  await expect(playhead(page)).toHaveText("00.042");
  await page.keyboard.press("End");
  await expect(playhead(page)).not.toHaveText("00.042");
  await page.keyboard.press("Home");
  await page.getByRole("button", { name: "Play", exact: true }).click();
  await expect(playhead(page)).not.toHaveText("00.000");
  await page.getByRole("button", { name: "Pause" }).click();
  const paused = await playhead(page).textContent();
  await page.waitForTimeout(150);
  await expect(playhead(page)).toHaveText(paused!);
  // Both panes show frames from the same instant.
  const labels = await page.getByText(/frame @/).allTextContents();
  expect(new Set(labels).size).toBe(1);
});

test("timeline track selection drives the inspector", async ({ page }) => {
  await open(page);
  await page.getByRole("button", { name: /Navigation menu opens and closes/ }).click();
  await page.locator("[data-track='motionpr-id:nav-panel::css-transition::transform']").click();
  const inspector = page.getByRole("tabpanel");
  await expect(inspector.getByRole("heading", { name: "nav-panel" })).toBeVisible();
  await expect(inspector.getByText("Duration 320ms → 560ms (+240ms, +75%)")).toBeVisible();
  await expect(inspector.getByRole("img", { name: /Baseline cubic-bezier/ })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(inspector.getByText("Select a track in the timeline")).toBeVisible();
});

test("switches comparison modes; the wipe divider works by keyboard", async ({ page }) => {
  await open(page);
  await page.keyboard.press("4");
  const wipe = page.getByRole("slider", { name: "Wipe position" });
  await expect(wipe).toHaveAttribute("aria-valuenow", "50");
  await wipe.focus();
  await page.keyboard.press("ArrowRight");
  await expect(wipe).toHaveAttribute("aria-valuenow", "52");
  await page.getByRole("radio", { name: "Difference blend" }).click();
  await expect(page.getByAltText("Candidate frame (difference blend)")).toBeVisible();
  await page.getByRole("radio", { name: "Onion skin + motion paths" }).click();
  await expect(page.getByRole("img", { name: /Motion paths/ })).toBeVisible();
  await page.getByRole("radio", { name: "Side by side" }).click();
  await expect(page.getByAltText(/Baseline frame at/)).toBeVisible();
});

test("difference explorer filters and navigates", async ({ page }) => {
  await open(page);
  await page.getByRole("tab", { name: /Differences/ }).click();
  await page
    .getByRole("group", { name: "Category filters" })
    .getByRole("button", { name: /Removed/ })
    .click();
  const list = page.getByRole("tabpanel").getByRole("listitem");
  await expect(list).toHaveCount(1);
  await list.first().getByRole("button").click();
  await expect(
    page.getByRole("tabpanel").getByRole("heading", { name: "case-image" }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: /Case study image reveal/ })).toHaveAttribute(
    "aria-current",
    "true",
  );
});

test("command menu jumps to a scenario", async ({ page }) => {
  await open(page);
  await page.keyboard.press("Control+k");
  const dialog = page.getByRole("dialog", { name: "Command menu" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("combobox").fill("gsap hero");
  await page.keyboard.press("Enter");
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("button", { name: /GSAP hero timeline/ })).toHaveAttribute(
    "aria-current",
    "true",
  );
});

test("exports comparison.json and shows shortcuts", async ({ page }) => {
  await open(page);
  await page.getByRole("button", { name: "Export" }).click();
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("menuitem", { name: /Download comparison.json/ }).click(),
  ]);
  expect(download.suggestedFilename()).toBe("comparison.json");
  await page.keyboard.press("Escape");
  await page.keyboard.press("?");
  await expect(page.getByRole("dialog", { name: "Keyboard shortcuts" })).toBeVisible();
});

test("remains usable with reduced motion", async ({ browser }) => {
  const context = await browser.newContext({ reducedMotion: "reduce" });
  const page = await context.newPage();
  await open(page);
  await page.getByRole("button", { name: /FAQ accordion/ }).click();
  await page.getByRole("button", { name: "Next frame" }).click();
  await expect(playhead(page)).not.toHaveText("00.000");
  await context.close();
});

test("filters timeline rows by engine and inspects Lenis scroll motion", async ({ page }) => {
  const errors = await open(page);
  await page.getByRole("button", { name: /Lenis smooth scroll to the journal/ }).click();
  await page.getByRole("button", { name: "scrolled" }).click();
  const filter = page.getByRole("group", { name: "Filter by engine" });
  await expect(filter.getByRole("button", { name: "Lenis" })).toBeVisible();
  await expect(filter.getByRole("button", { name: "GSAP" })).toBeVisible();
  // Scroll lane → scroll inspector with metrics and charts synchronized to the playhead.
  await page.getByRole("gridcell", { name: /Lenis · page, scroll motion/ }).click();
  await expect(page.getByText("Scroll position over time")).toBeVisible();
  await expect(page.getByText("Velocity (derived from rendered positions)")).toBeVisible();
  await expect(
    page.getByText("Normalized progress over the movement (scroll easing)"),
  ).toBeVisible();
  await expect(
    page.getByRole("cell", { name: "lerp" }).or(page.getByText("lerp", { exact: true })),
  ).toBeVisible();
  await expect(page.getByText(/Scroll takes \d+ms → \d+ms to settle/).first()).toBeVisible();
  // Engine filter: only GSAP hides the Lenis lane and keeps the ScrollTrigger track.
  await filter.getByRole("button", { name: "GSAP" }).click();
  await expect(page.getByRole("gridcell", { name: /Lenis · page, scroll motion/ })).toHaveCount(0);
  await expect(
    page.locator("[data-track='motionpr-id:journal-image::gsap::anonymous']"),
  ).toBeVisible();
  await filter.getByRole("button", { name: "GSAP" }).click();
  await expect(page.getByRole("gridcell", { name: /Lenis · page, scroll motion/ })).toBeVisible();
  expect(errors).toEqual([]);
});

test("shows Anime.js identity, provenance and timeline membership", async ({ page }) => {
  await open(page);
  await page.getByRole("button", { name: /Anime\.js process timeline/ }).click();
  await expect(page.getByRole("gridcell", { name: /^process/ }).first()).toBeVisible();
  await page.locator("[data-track^='motionpr-id:process-bar']").click();
  await expect(page.getByText(/Anime\.js · rendered by JavaScript/)).toBeVisible();
  await expect(page.getByText(/timeline process/)).toBeVisible();
  await expect(page.getByText(/startTime: observed/)).toBeVisible();
});

test("difference explorer jumps to scroll records", async ({ page }) => {
  await open(page);
  await page.getByRole("tab", { name: /Differences/ }).click();
  await page.getByRole("button", { name: /Lenis scroll: Scroll setting lerp/ }).click();
  await expect(page.getByText("Scroll position over time")).toBeVisible();
});

test("inspects what moved inside a canvas, from the timeline and from a difference", async ({
  page,
}) => {
  // The demo draws nothing by hand: its menu gets a canvas whose picture now moves further.
  const html = await readFile(resolve(".tmp/e2e/report/index.html"), "utf8");
  const script =
    /(<script id="motionpr-report-data" type="application\/json">)([\s\S]*?)(<\/script>)/;
  const data = JSON.parse(script.exec(html)![2]!) as ReportData;
  const picture = (distance: number): PixelMotionRecord => ({
    id: "canvas:test-id:globe",
    kind: "canvas",
    context: "webgl2",
    element: {
      key: "test-id:globe",
      method: "test-id",
      confidence: "high",
      selector: '[data-testid="globe"]',
      tag: "canvas",
      warnings: [],
    },
    size: { width: 640, height: 360 },
    grid: { width: 128, height: 72, scale: 5 },
    clock: "window",
    samples: Array.from({ length: 21 }, (_, i) => ({
      time: i * 15,
      x: (distance * i) / 20,
      y: 0,
      travel: (distance * i) / 20,
      coverage: 0.1,
      change: 0.01,
    })),
    region: { x: 40, y: 60, width: 60 + distance, height: 60 },
    running: false,
    endless: false,
    completeness: { status: "complete", reasons: [] },
    meta: {},
  });
  const result = data.comparison!.scenarios.find((s) => /Navigation menu/.test(s.name))!;
  const compared = result.checkpoints[0]!;
  const sides = [data.baseline!, data.candidate].map((b) =>
    b.scenarios
      .find((s) => s.key === result.key)!
      .checkpoints.find((c) => c.label === compared.label)!,
  );
  sides[0]!.pixelMotion = [picture(200)];
  sides[1]!.pixelMotion = [picture(320)];
  compared.pixels = comparePixelRecords(
    sides[0]!.pixelMotion,
    sides[1]!.pixelMotion,
    comparisonConfigSchema.parse({}),
  );
  const title = "Canvas globe: Picture moves 200px → 320px (+120px)";
  data.comparison!.differences.push({
    ...data.comparison!.differences[0]!,
    id: "picture",
    severity: "warning",
    category: "property",
    scenarioKey: result.key,
    checkpoint: compared.label,
    animationKey: null,
    pixelKey: "canvas:test-id:globe",
    source: "canvas",
    title,
    detail: title,
    measurement: "estimated",
  });
  await writeFile(
    resolve(".tmp/e2e/report/pixels.html"),
    html.replace(script, (_, open: string, _data: string, close: string) =>
      [open, serializeJsonForHtml(data), close].join(""),
    ),
  );
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(pathToFileURL(resolve(".tmp/e2e/report/pixels.html")).href);
  await page.getByRole("button", { name: /Navigation menu opens and closes/ }).click();

  await page.locator("[data-track='pixels:canvas:test-id:globe']").click();
  const inspector = page.getByRole("tabpanel");
  await expect(inspector.getByRole("heading", { name: "globe" })).toBeVisible();
  await expect(inspector.getByText("Picture moves 200px → 320px (+120px)")).toBeVisible();
  await expect(inspector.getByText("Distance moved over time")).toBeVisible();
  await expect(inspector.getByRole("img", { name: /^Path of the moving region/ })).toBeVisible();
  const row = inspector.getByRole("row").filter({ hasText: "moved" }).first();
  await expect(row).toContainText("200 px at 0°");
  await expect(row).toContainText("320 px at 0°");

  const filter = page.getByRole("group", { name: "Filter by engine" });
  await filter.getByRole("button", { name: "Canvas" }).click();
  await expect(page.locator("[data-track]")).toHaveCount(1);
  await filter.getByRole("button", { name: "Canvas" }).click();
  await page.keyboard.press("Escape");
  await expect(inspector.getByRole("heading", { name: "globe" })).toBeHidden();

  await page.getByRole("tab", { name: /Differences/ }).click();
  await page.getByRole("button", { name: /Canvas globe: Picture moves/ }).click();
  await expect(page.getByText("Distance moved over time")).toBeVisible();
  expect(errors).toEqual([]);
});

test("shows motion budget findings in the top bar and the inspector", async ({ page }) => {
  // The demo report checked against budgets its candidate breaks, written next to it.
  const html = await readFile(resolve(".tmp/e2e/report/index.html"), "utf8");
  const element =
    /(<script id="motionpr-report-data" type="application\/json">)([\s\S]*?)(<\/script>)/;
  const data = JSON.parse(element.exec(html)![2]!) as ReportData;
  const budgets = checkBudgets(
    data.candidate,
    budgetsConfigSchema.parse({ durations: { base: 320 }, maxDuration: 400 }),
  )!;
  const panel = budgets.findings.find(
    (f) => f.rule === "duration" && f.element === "motionpr-id:nav-panel",
  );
  expect(panel).toBeDefined();
  await writeFile(
    resolve(".tmp/e2e/report/budgets.html"),
    html.replace(element, (_, open: string, _data: string, close: string) =>
      [open, serializeJsonForHtml({ ...data, budgets }), close].join(""),
    ),
  );
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(pathToFileURL(resolve(".tmp/e2e/report/budgets.html")).href);
  await expect(page.getByTestId("budgets")).toHaveText(`Over budget${budgets.findings.length}`);

  await page.getByRole("button", { name: /Navigation menu opens and closes/ }).click();
  await page
    .getByRole("navigation", { name: "Scenarios" })
    .getByRole("button", { name: new RegExp(` ${panel!.checkpoint} [\\d.]+m?s$`) })
    .click();
  const inspector = page.getByRole("tabpanel");
  const list = inspector.getByTestId("budget-findings");
  await expect(list.getByText(panel!.message)).toBeVisible();
  const row = list.getByRole("listitem").filter({ hasText: panel!.message });
  await row.getByRole("button", { name: "Inspect the animation" }).click();
  await expect(inspector.getByRole("heading", { name: "nav-panel" })).toBeVisible();
  await expect(inspector.getByTestId("budget-findings").getByText(panel!.message)).toBeVisible();

  await page.keyboard.press("Escape");
  const ceiling = inspector
    .getByTestId("budget-findings")
    .getByRole("listitem")
    .filter({ hasText: "Motion runs until" });
  await ceiling.getByRole("button", { name: /^Go to / }).click();
  await expect(playhead(page)).not.toHaveText("00.000");
  expect(errors).toEqual([]);
});

test("shows reduced-motion findings in the top bar and the inspector", async ({ page }) => {
  // The demo's candidate audited as if it were its own reduced-motion capture: what moves far
  // is named, and leads to the same animation of the (full-motion) candidate.
  const html = await readFile(resolve(".tmp/e2e/report/index.html"), "utf8");
  const element =
    /(<script id="motionpr-report-data" type="application\/json">)([\s\S]*?)(<\/script>)/;
  const data = JSON.parse(element.exec(html)![2]!) as ReportData;
  const accessibility = auditReducedMotion({
    reduced: data.candidate,
    full: data.candidate,
    config: accessibilityConfigSchema.parse({ maxDistance: 24 }),
  });
  const slide = accessibility.findings.find(
    (f) =>
      f.rule === "large-translation" &&
      f.element === "motionpr-id:nav-panel" &&
      f.animations.length === 1,
  );
  expect(slide).toBeDefined();
  await writeFile(
    resolve(".tmp/e2e/report/accessibility.html"),
    html.replace(element, (_, open: string, _data: string, close: string) =>
      [
        open,
        serializeJsonForHtml({ ...data, candidate: { ...data.candidate, accessibility } }),
        close,
      ].join(""),
    ),
  );
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(pathToFileURL(resolve(".tmp/e2e/report/accessibility.html")).href);
  await expect(page.getByTestId("accessibility")).toHaveText(
    `Reduced motion${accessibility.findings.length}`,
  );

  await page.getByRole("button", { name: /Navigation menu opens and closes/ }).click();
  await page
    .getByRole("navigation", { name: "Scenarios" })
    .getByRole("button", { name: new RegExp(` ${slide!.checkpoint} [\\d.]+m?s$`) })
    .click();
  const inspector = page.getByRole("tabpanel");
  const list = inspector.getByTestId("accessibility-findings");
  const row = list.getByRole("listitem").filter({ hasText: slide!.message });
  await expect(row).toBeVisible();
  await expect(row).toContainText("WCAG 2.3.3");
  await row.getByRole("button", { name: "Inspect the animation" }).click();
  await expect(inspector.getByRole("heading", { name: "nav-panel" })).toBeVisible();
  await expect(
    inspector.getByTestId("accessibility-findings").getByText(slide!.message),
  ).toBeVisible();
  expect(errors).toEqual([]);
});

test("opens at a report link and keeps the address on what is shown", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(`${REPORT}#scenario=navigation%40default&checkpoint=closed&t=250`);
  const nav = page.getByRole("navigation", { name: "Scenarios" });
  await expect(nav.getByRole("button", { name: /^Warning closed / })).toHaveAttribute(
    "aria-current",
    "true",
  );
  await expect(playhead(page)).toHaveText("00.250");
  // The fragment follows what is shown: a step while paused writes the new time.
  await page.getByRole("button", { name: "Next frame" }).click();
  await expect(playhead(page)).not.toHaveText("00.250");
  const shown = (await playhead(page).textContent())!.replace(/^0+(?=\d)/, "");
  await expect(page).toHaveURL(
    new RegExp(
      `#scenario=navigation%40default&checkpoint=closed&t=${Math.round(Number(shown) * 1000)}$`,
    ),
  );
  // Another checkpoint starts at 0 and drops the time from the fragment.
  await nav.getByRole("button", { name: /^Warning open / }).click();
  await expect(page).toHaveURL(/#scenario=navigation%40default&checkpoint=open$/);
  await expect(playhead(page)).toHaveText("00.000");
  // A fragment edited by hand is followed.
  await page.evaluate(() => {
    location.hash = "#scenario=modal%40default&checkpoint=open&t=100";
  });
  await expect(
    nav.getByRole("button", { name: /Booking dialog entrance and exit/ }),
  ).toHaveAttribute("aria-current", "true");
  await expect(
    nav
      .getByRole("list", { name: "Checkpoints of Booking dialog entrance and exit" })
      .getByRole("button", { name: / open / }),
  ).toHaveAttribute("aria-current", "true");
  await expect(playhead(page)).toHaveText("00.100");
  // An unknown scenario opens the report as usual.
  await page.goto(`${REPORT}#scenario=nope%40default`);
  await expect(nav).toBeVisible();
  expect(errors).toEqual([]);
});

test("writes animated previews that browsers play, linked from summary.md", async ({ page }) => {
  const dir = resolve(".tmp/e2e/report");
  const summary = await readFile(resolve(dir, "summary.md"), "utf8");
  const links = [
    ...summary.matchAll(/\[!\[[^\]]*\]\((previews\/[^)]+\.png)\)\]\(index\.html(#[^)]+)\)/g),
  ];
  expect(links.length).toBeGreaterThan(1);
  expect(links.length).toBeLessThanOrEqual(10);
  const [, file, hash] = links[0]!;
  // ImageDecoder needs a secure context: serve a blank page from a routed https origin.
  await page.route("https://preview.test/**", (r) =>
    r.fulfill({ contentType: "text/html", body: "<!doctype html><title>preview</title>" }),
  );
  await page.goto("https://preview.test/");
  const bytes = (await readFile(resolve(dir, file!))).toString("base64");
  const track = await page.evaluate(async (b64) => {
    const data = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const decoder = new ImageDecoder({ data, type: "image/png" });
    await decoder.tracks.ready;
    const t = decoder.tracks.selectedTrack!;
    const last = await decoder.decode({ frameIndex: t.frameCount - 1 });
    return { animated: t.animated, frames: t.frameCount, last: last.image.displayWidth };
  }, bytes);
  expect(track.animated).toBe(true);
  expect(track.frames).toBeGreaterThan(2);
  expect(track.last).toBeGreaterThan(100);
  // The preview's link opens the report at its checkpoint and moment.
  await page.goto(`${REPORT}${hash}`);
  await expect(page.getByRole("navigation", { name: "Scenarios" })).toBeVisible();
  const t = Number(new URLSearchParams(hash!.slice(1)).get("t") ?? 0);
  await expect(playhead(page)).toHaveText(
    `${String(Math.floor(t / 1000)).padStart(2, "0")}.${String(t % 1000).padStart(3, "0")}`,
  );
});
