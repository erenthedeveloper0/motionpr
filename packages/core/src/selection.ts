/**
 * Which of the configured scenarios a capture covers. A capture of every scenario has no
 * selection; one made with `--scenario` or `--viewport` records its filters, so that comparing it
 * with a complete baseline leaves the scenarios it never ran out instead of calling them removed.
 */
import { z } from "zod";

export const captureSelectionSchema = z.object({
  /** `--scenario` filters as given: scenario ids, comma lists or `*` / `?` globs. */
  scenarios: z.array(z.string()).optional(),
  /** `--viewport` names. */
  viewports: z.array(z.string()).optional(),
});
export type CaptureSelection = z.infer<typeof captureSelectionSchema>;

function globToRegExp(glob: string): RegExp {
  return new RegExp(
    `^${glob
      .replace(/[.+^${}()|[\]\\]/g, "\\$&")
      .replace(/\*/g, ".*")
      .replace(/\?/g, ".")}$`,
  );
}

/** Scenario filters as patterns: comma lists split, blanks dropped, `*` and `?` as globs. */
export function scenarioPatterns(filters: readonly string[]): RegExp[] {
  return filters
    .flatMap((f) => f.split(","))
    .map((f) => f.trim())
    .filter(Boolean)
    .map(globToRegExp);
}

/**
 * The selection a capture with these filters covers, or undefined when it covers every scenario
 * (no filter given).
 */
export function selectionOf(options: {
  scenarios?: readonly string[] | undefined;
  viewports?: readonly string[] | undefined;
}): CaptureSelection | undefined {
  const scenarios = options.scenarios?.length ? [...options.scenarios] : undefined;
  const viewports = options.viewports?.length ? [...options.viewports] : undefined;
  if (!scenarios && !viewports) return undefined;
  return { ...(scenarios ? { scenarios } : {}), ...(viewports ? { viewports } : {}) };
}

/** Whether a scenario run (`<id>@<viewport>`) is inside a selection. */
export function selectionCovers(
  selection: CaptureSelection | undefined,
  scenario: { id: string; viewport: { name: string } },
): boolean {
  if (!selection) return true;
  if (selection.scenarios) {
    const patterns = scenarioPatterns(selection.scenarios);
    if (patterns.length && !patterns.some((p) => p.test(scenario.id))) return false;
  }
  if (selection.viewports && !selection.viewports.includes(scenario.viewport.name)) return false;
  return true;
}

/** Human description of a selection, e.g. `--scenario menu,cart --viewport mobile`. */
export function describeSelection(selection: CaptureSelection): string {
  return [
    selection.scenarios?.length ? `--scenario ${selection.scenarios.join(",")}` : "",
    selection.viewports?.length ? `--viewport ${selection.viewports.join(",")}` : "",
  ]
    .filter(Boolean)
    .join(" ");
}
