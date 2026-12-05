/**
 * Results of checking a capture against the motion budgets in `budgets` (see
 * docs/configuration/budgets.md). Budgets need no baseline: they hold every capture to the same
 * rules, from the first run.
 */
import type { BudgetRule, ResolvedBudgets } from "./config/schema.ts";

export type BudgetSeverity = "critical" | "warning" | "info";

/** One place where a capture breaks a budget. */
export interface BudgetFinding {
  rule: BudgetRule;
  severity: BudgetSeverity;
  /** Scenario key, `<scenario id>@<viewport name>`. */
  scenario: string;
  /** Checkpoint label. */
  checkpoint: string;
  /** Element key, for findings about one element (`test-id:menu`). */
  element?: string;
  /** Ids of the animation records concerned. */
  animations: string[];
  /** Animated properties concerned. */
  properties?: string[];
  /** What the capture shows: `1240ms`, `ease-in-out`, `height`, `14 elements`. */
  value: string;
  /** What the budget allows: `at most 800ms`, `200ms or 320ms`. */
  allowed: string;
  /** Window time (ms from the checkpoint's origin) the finding refers to. */
  time?: number;
  message: string;
}

export interface BudgetResult {
  /** `failed` when a finding reaches `failOn`. */
  status: "passed" | "failed";
  failOn: ResolvedBudgets["failOn"];
  /** Rules that were checked (configured and not turned `off`). */
  rules: BudgetRule[];
  checked: { scenarios: number; checkpoints: number; animations: number };
  counts: Record<BudgetSeverity, number>;
  findings: BudgetFinding[];
}

/** True when the config sets at least one budget, so captures have something to be checked against. */
export function budgetsConfigured(budgets: ResolvedBudgets): boolean {
  return (
    budgets.maxDuration !== undefined ||
    budgets.maxConcurrent !== undefined ||
    budgets.durations !== undefined ||
    budgets.easings !== undefined ||
    budgets.layoutProperties ||
    budgets.overrides.some(
      (o) => typeof o.maxDuration === "number" || typeof o.maxConcurrent === "number",
    )
  );
}
