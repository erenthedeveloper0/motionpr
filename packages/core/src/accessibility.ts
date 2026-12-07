/**
 * Results of the motion accessibility audit (see docs/configuration/accessibility.md): every
 * scenario captured a second time with `prefers-reduced-motion: reduce`, and what still moves
 * checked against what reduced motion should take away. Stored in `capture.json` as
 * `accessibility`, since `0.8.0-alpha`.
 *
 * Rule names, units and WCAG references are plain strings in the stored form, so that a capture
 * written by a later MotionPR with more rules stays readable here.
 */
import { z } from "zod";
import type { AccessibilityRule, ResolvedAccessibility } from "./config/schema.ts";

/**
 * Checkpoint the reduced-motion capture adds at page load to every scenario that does not begin
 * with a `capture` step: motion that plays on its own from load (a marquee, a looping hero) is
 * not part of the checkpoints an interaction opens.
 */
export const AUDIT_LOAD_CHECKPOINT = "page load (reduced-motion audit)";

/** The WCAG 2.2 success criterion each rule is about. */
export const ACCESSIBILITY_WCAG: Record<AccessibilityRule, { id: string; name: string }> = {
  "large-translation": { id: "2.3.3", name: "Animation from Interactions" },
  zoom: { id: "2.3.3", name: "Animation from Interactions" },
  "scroll-linked": { id: "2.3.3", name: "Animation from Interactions" },
  "smooth-scroll": { id: "2.3.3", name: "Animation from Interactions" },
  "autoplay-loop": { id: "2.2.2", name: "Pause, Stop, Hide" },
};

const severity = z.enum(["critical", "warning", "info"]);
export type AccessibilitySeverity = z.infer<typeof severity>;

export const accessibilityFindingSchema = z.object({
  /** `large-translation`, `zoom`, `scroll-linked`, `smooth-scroll` or `autoplay-loop`. */
  rule: z.string(),
  severity,
  /** WCAG success criterion: `2.3.3` (Animation from Interactions) or `2.2.2` (Pause, Stop, Hide). */
  wcag: z.string(),
  /** Scenario key, `<scenario id>@<viewport name>`. */
  scenario: z.string(),
  /** Checkpoint label. */
  checkpoint: z.string(),
  /** Element key of what moves (`test-id:hero`), or of the scroller (`window` for the page). */
  element: z.string(),
  /** CSS selector that finds the element in the page; absent for the page scroller. */
  selector: z.string().optional(),
  /** Readable label of the element, when it has one. */
  label: z.string().optional(),
  /** Ids of the animation records concerned (in the reduced-motion capture). */
  animations: z.array(z.string()),
  /** Scroll motion record concerned (`smooth-scroll`). */
  scroll: z.string().optional(),
  /** Animated properties concerned. */
  properties: z.array(z.string()).default([]),
  /** Furthest the element (or the scroll position) moves from where it starts, in px. */
  distance: z.number().nullable(),
  /** Fastest it moves, in px per second; null when it could not be measured. */
  speed: z.number().nullable(),
  /** Scroll-linked motion: px the element moves per px scrolled; null when unknown. */
  scrollRate: z.number().nullable().optional(),
  /** Largest scale change, as a fraction (0.25 = 25% larger or smaller). */
  scaleChange: z.number().nullable().optional(),
  /** Active duration in ms; null when it repeats forever or is not time-based. */
  duration: z.number().nullable(),
  iterations: z.union([z.number(), z.literal("infinite")]).optional(),
  /** Window time (ms from the checkpoint's origin) at which it starts. */
  time: z.number().optional(),
  /**
   * The same motion in the full-motion capture of this run: `unchanged` when reduced motion
   * leaves it as it is, `changed` when it moves otherwise there, `absent` when that capture did
   * not record it; null when the run had no full-motion capture (the config captures reduced
   * motion already).
   */
  fullMotion: z
    .object({
      status: z.enum(["unchanged", "changed", "absent"]),
      distance: z.number().nullable(),
      scaleChange: z.number().nullable().optional(),
    })
    .nullable(),
  /** What the capture shows: `moves 240px at up to 1900px/s`. */
  value: z.string(),
  /** What reduced motion should leave: `at most 48px`. */
  allowed: z.string(),
  message: z.string(),
});
export type AccessibilityFinding = z.infer<typeof accessibilityFindingSchema>;

export const accessibilityResultSchema = z.object({
  /** `failed` when a finding reaches `failOn` (`never` by default). */
  status: z.enum(["passed", "failed"]),
  failOn: z.enum(["critical", "warning", "info", "never"]),
  /** Rules that were checked (not turned `off`). */
  rules: z.array(z.string()),
  /** The thresholds the rules applied. */
  thresholds: z.object({
    maxDistance: z.number(),
    maxScaleChange: z.number(),
    maxLoopDuration: z.number(),
  }),
  checked: z.object({
    scenarios: z.number().int(),
    checkpoints: z.number().int(),
    /** Animation records in the reduced-motion capture. */
    animations: z.number().int(),
    /** Animation records in the full-motion capture; null without one. */
    fullMotionAnimations: z.number().int().nullable(),
    /** Scrollers that moved in the reduced-motion capture. */
    scrollers: z.number().int(),
  }),
  /** Scenario keys whose reduced-motion capture failed: they were not audited. */
  failedScenarios: z.array(z.string()).default([]),
  counts: z.object({
    critical: z.number().int(),
    warning: z.number().int(),
    info: z.number().int(),
  }),
  findings: z.array(accessibilityFindingSchema),
});
export type AccessibilityResult = z.infer<typeof accessibilityResultSchema>;

/** Whether a run audits reduced motion: `--accessibility` / `--no-accessibility`, else the config. */
export function accessibilityEnabled(
  config: ResolvedAccessibility,
  flag: boolean | undefined,
): boolean {
  return flag ?? config.enabled;
}

const RANK = { info: 1, warning: 2, critical: 3, never: Number.POSITIVE_INFINITY } as const;

/** `failed` when a finding is at or above `failOn`. */
export function accessibilityStatus(
  findings: readonly Pick<AccessibilityFinding, "severity">[],
  failOn: AccessibilityResult["failOn"],
): AccessibilityResult["status"] {
  return findings.some((f) => RANK[f.severity] >= RANK[failOn]) ? "failed" : "passed";
}

/** Findings per severity. */
export function accessibilityCounts(
  findings: readonly Pick<AccessibilityFinding, "severity">[],
): AccessibilityResult["counts"] {
  const counts = { critical: 0, warning: 0, info: 0 };
  for (const f of findings) counts[f.severity]++;
  return counts;
}

/**
 * Puts together the audits of captures of different scenarios (the shards of one run): findings,
 * failed scenarios and what was checked add up; the rules, thresholds and `failOn` are the first
 * audit's. Undefined when none of them audited.
 */
export function mergeAccessibilityResults(
  results: readonly (AccessibilityResult | undefined)[],
): AccessibilityResult | undefined {
  const audits = results.filter((r): r is AccessibilityResult => r !== undefined);
  const first = audits[0];
  if (!first) return undefined;
  const findings = audits.flatMap((r) => r.findings);
  const full = audits.map((r) => r.checked.fullMotionAnimations);
  return {
    status: accessibilityStatus(findings, first.failOn),
    failOn: first.failOn,
    rules: [...new Set(audits.flatMap((r) => r.rules))],
    thresholds: first.thresholds,
    checked: {
      scenarios: sum(audits.map((r) => r.checked.scenarios)),
      checkpoints: sum(audits.map((r) => r.checked.checkpoints)),
      animations: sum(audits.map((r) => r.checked.animations)),
      fullMotionAnimations: full.every((n): n is number => n !== null) ? sum(full) : null,
      scrollers: sum(audits.map((r) => r.checked.scrollers)),
    },
    failedScenarios: audits.flatMap((r) => r.failedScenarios),
    counts: accessibilityCounts(findings),
    findings,
  };
}

function sum(values: readonly number[]): number {
  return values.reduce((a, b) => a + b, 0);
}
