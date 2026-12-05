import { describe, expect, it } from "vitest";
import {
  captureBundleSchema,
  describeSelection,
  scenarioPatterns,
  selectionCovers,
  selectionOf,
} from "../src/index.ts";

const run = (id: string, viewport = "default") => ({ id, viewport: { name: viewport } });

describe("capture selection", () => {
  it("is absent for a capture of every scenario", () => {
    expect(selectionOf({})).toBeUndefined();
    expect(selectionOf({ scenarios: [], viewports: [] })).toBeUndefined();
    expect(selectionCovers(undefined, run("anything", "any"))).toBe(true);
  });

  it("records --scenario and --viewport as given", () => {
    expect(selectionOf({ scenarios: ["menu,cart"], viewports: ["mobile"] })).toEqual({
      scenarios: ["menu,cart"],
      viewports: ["mobile"],
    });
    expect(selectionOf({ viewports: ["mobile"] })).toEqual({ viewports: ["mobile"] });
  });

  it("matches scenarios the way --scenario selects them: comma lists, * and ? globs, exact ids", () => {
    const selection = { scenarios: ["menu, cart-*", "step-?"] };
    expect(selectionCovers(selection, run("menu"))).toBe(true);
    expect(selectionCovers(selection, run("cart-open"))).toBe(true);
    expect(selectionCovers(selection, run("step-1"))).toBe(true);
    expect(selectionCovers(selection, run("step-10"))).toBe(false);
    expect(selectionCovers(selection, run("menus"))).toBe(false);
    // Regex characters in ids are literal.
    expect(selectionCovers({ scenarios: ["a.b"] }, run("axb"))).toBe(false);
    expect(scenarioPatterns([" , ", "a,,b"]).map(String)).toEqual(["/^a$/", "/^b$/"]);
  });

  it("matches viewports by name, together with the scenario filter", () => {
    const selection = { scenarios: ["menu"], viewports: ["mobile"] };
    expect(selectionCovers(selection, run("menu", "mobile"))).toBe(true);
    expect(selectionCovers(selection, run("menu", "desktop"))).toBe(false);
    expect(selectionCovers(selection, run("cart", "mobile"))).toBe(false);
  });

  it("describes itself with the flags that made it", () => {
    expect(describeSelection({ scenarios: ["menu", "cart-*"], viewports: ["mobile"] })).toBe(
      "--scenario menu,cart-* --viewport mobile",
    );
  });

  it("is optional in the capture schema, so older captures read unchanged", () => {
    const shape = captureBundleSchema.shape.selection;
    expect(shape.safeParse(undefined).success).toBe(true);
    expect(shape.safeParse({ scenarios: ["menu"] }).success).toBe(true);
    expect(shape.safeParse({ scenarios: [1] }).success).toBe(false);
  });
});
