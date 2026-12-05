import { describe, expect, it } from "vitest";
import type { CaptureEvent } from "@motionpr/capture";
import { Terminal } from "../src/output/terminal.ts";
import { captureProgress, forEachEngine, parseWorkers } from "../src/commands/shared.ts";

/** A terminal that writes into an array instead of stderr. */
function recording() {
  const lines: string[] = [];
  const stream = {
    isTTY: false,
    write(chunk: string) {
      lines.push(...chunk.split("\n").filter(Boolean));
      return true;
    },
  } as unknown as NodeJS.WriteStream;
  return { t: new Terminal({ color: false, ci: true, stream }), lines, stream };
}

describe("captureProgress", () => {
  it("keeps each scenario run's counts apart when runs overlap (was: shared counters)", () => {
    const { t, lines } = recording();
    const on = captureProgress(t, { concurrent: true });
    const events: CaptureEvent[] = [
      { type: "scenario:start", key: "a@default", name: "a", index: 0, total: 2 },
      { type: "scenario:start", key: "b@default", name: "b", index: 1, total: 2 },
      { type: "checkpoint", key: "a@default", label: "x", animations: 3, frames: 0 },
      { type: "checkpoint", key: "b@default", label: "y", animations: 5, frames: 0 },
      { type: "checkpoint", key: "b@default", label: "z", animations: 1, frames: 0 },
      { type: "scenario:end", key: "b@default", status: "passed", durationMs: 20 },
      { type: "scenario:end", key: "a@default", status: "failed", durationMs: 30, error: "boom" },
    ];
    for (const e of events) on(e);
    // The terminal's own symbols: ASCII ones (`->`, `√`, `×`) where a Windows console may not
    // show Unicode, as in CI.
    const { arrow, ok, fail } = t.symbols;
    expect(lines.filter((l) => l.includes("@default"))).toEqual([
      `  ${arrow} [1/2] a@default`,
      `  ${arrow} [2/2] b@default`,
      `  ${ok} b@default  2 checkpoints · 6 animations · 20ms`,
      `  ${fail} a@default  failed`,
    ]);
    expect(lines).toContain("    boom");
  });

  it("follows one run at a time with a spinner otherwise", () => {
    const { t, lines } = recording();
    const on = captureProgress(t);
    on({ type: "scenario:start", key: "a@default", name: "a", index: 0, total: 1 });
    on({ type: "checkpoint", key: "a@default", label: "x", animations: 2, frames: 0 });
    on({ type: "scenario:end", key: "a@default", status: "passed", durationMs: 5 });
    expect(lines.at(-1)).toBe(`  ${t.symbols.ok} a@default  1 checkpoint · 2 animations · 5ms`);
  });
});

describe("forEachEngine", () => {
  it("runs engines one after another on the terminal itself", async () => {
    const { t, lines } = recording();
    const order: string[] = [];
    const out = await forEachEngine(t, ["chromium", "firefox"], false, async (browser, own) => {
      expect(own).toBe(t);
      order.push(browser);
      own.write(browser);
      return browser.length;
    });
    expect(out).toEqual([8, 7]);
    expect(order).toEqual(["chromium", "firefox"]);
    expect(lines).toEqual(["chromium", "firefox"]);
  });

  it("runs engines at the same time and prints each one's output whole, in engine order", async () => {
    const { t, lines } = recording();
    const started: string[] = [];
    const delays = { chromium: 30, firefox: 5, webkit: 15 } as const;
    const out = await forEachEngine(
      t,
      ["chromium", "firefox", "webkit"],
      true,
      async (browser, own) => {
        expect(own).not.toBe(t);
        started.push(browser);
        own.write(`${browser} 1`);
        await new Promise((r) => setTimeout(r, delays[browser as keyof typeof delays]));
        own.write(`${browser} 2`);
        return browser;
      },
    );
    expect(started).toEqual(["chromium", "firefox", "webkit"]); // all started before any ended
    expect(out).toEqual(["chromium", "firefox", "webkit"]);
    expect(lines).toEqual([
      "chromium 1",
      "chromium 2",
      "firefox 1",
      "firefox 2",
      "webkit 1",
      "webkit 2",
    ]);
  });

  it("lets every engine finish and print before throwing the first error", async () => {
    const { t, lines } = recording();
    await expect(
      forEachEngine(t, ["chromium", "firefox"], true, async (browser, own) => {
        own.write(`${browser} ran`);
        if (browser === "chromium") throw new Error("chromium broke");
        await new Promise((r) => setTimeout(r, 10));
        return browser;
      }),
    ).rejects.toThrow("chromium broke");
    expect(lines).toEqual(["chromium ran", "firefox ran"]);
  });
});

describe("--workers", () => {
  it("takes whole numbers from 1 to 16", () => {
    expect(parseWorkers(undefined)).toBeUndefined();
    expect(parseWorkers("4")).toBe(4);
    for (const bad of ["0", "17", "1.5", "two", ""])
      expect(() => parseWorkers(bad), bad).toThrow(/Invalid --workers/);
  });
});
