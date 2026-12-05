/**
 * Motion budgets: rules a capture is held to on its own, without a baseline. A ceiling on how long
 * an interaction's motion lasts and on how many elements move at once, the durations and easing
 * curves a design system allows, and layout properties animated where `transform` would do.
 */
import {
  BUDGET_RULES,
  EASING_SAMPLE_COUNT,
  animationInterval,
  budgetsConfigured,
  compareEasingSamples,
  cssEasingSamples,
  describeEasingShape,
  resampleEasing,
  scenarioPatterns,
  type AnimationRecord,
  type BudgetFinding,
  type BudgetResult,
  type BudgetRule,
  type BudgetSeverity,
  type CaptureBundle,
  type Checkpoint,
  type ResolvedBudgets,
  type ScenarioResult,
} from "@motionpr/core";

const RANK: Record<BudgetSeverity | "never", number> = {
  info: 1,
  warning: 2,
  critical: 3,
  never: Number.POSITIVE_INFINITY,
};

/** Properties whose animation makes the browser lay the page out again on every frame. */
const LAYOUT_PROPERTY =
  /^(?:(?:min-|max-)?(?:width|height|block-size|inline-size)|top|right|bottom|left|inset(?:-(?:block|inline)(?:-(?:start|end))?)?|(?:margin|padding)(?:-(?:top|right|bottom|left|block|inline)(?:-(?:start|end))?)?)$/;

/** Overlaps shorter than this (ms) do not count as elements moving at once. */
const OVERLAP_SLACK = 1;

interface DurationToken {
  name: string | null;
  value: number;
}
interface EasingToken {
  name: string | null;
  value: string;
  samples: number[];
}

/** Kebab-case CSS property name (`marginTop` → `margin-top`); custom properties are kept. */
function cssProperty(name: string): string {
  if (name.startsWith("--")) return name;
  return name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
}

function ms(value: number): string {
  const rounded = Math.round(value * 10) / 10;
  return `${Number.isInteger(rounded) ? rounded : rounded.toFixed(1)}ms`;
}

function list(items: readonly string[], last = "or"): string {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} ${last} ${items[items.length - 1]}`;
}

function matcher(patterns: readonly string[]): (value: string) => boolean {
  const res = scenarioPatterns(patterns);
  return (value) => res.some((re) => re.test(value));
}

function scrollLinked(record: AnimationRecord): boolean {
  return (
    record.scrollLink !== undefined || record.timeline === "scroll" || record.timeline === "view"
  );
}

/** Duration one iteration takes on screen, or null when it is unknown or instant. */
function visibleDuration(record: AnimationRecord): number | null {
  const { duration, playbackRate } = record.timing;
  if (duration === null || duration <= 0 || record.provenance.duration === "unavailable")
    return null;
  return duration / Math.abs(playbackRate || 1);
}

/** Animations measured in time that end: what the duration and easing tokens describe. */
function finiteTimed(record: AnimationRecord): boolean {
  return (
    !scrollLinked(record) &&
    record.timing.iterations !== "infinite" &&
    visibleDuration(record) !== null
  );
}

/** Animated properties, without those whose recorded values show they never change. */
function changingProperties(record: AnimationRecord): string[] {
  return record.properties
    .filter((t) => {
      const known = [t.from, t.to, ...t.keyframes.map((k) => k.value)].filter(
        (v): v is string => v !== null,
      );
      return known.length < 2 || new Set(known).size > 1;
    })
    .map((t) => cssProperty(t.property));
}

function propertiesOf(records: readonly AnimationRecord[]): string[] {
  return [...new Set(records.flatMap((r) => r.properties.map((t) => cssProperty(t.property))))];
}

function curveOf(record: AnimationRecord): { value: string; samples: number[] }[] | null {
  const effective = record.timing.effectiveEasing;
  if (effective.kind === "per-keyframe") {
    const segments = [...new Set((record.timing.keyframeEasings ?? []).slice(0, -1))];
    const curves = segments.map((value) => ({ value, samples: cssEasingSamples(value) }));
    return curves.every((c) => c.samples !== null)
      ? curves.map((c) => ({ value: c.value, samples: c.samples! }))
      : null;
  }
  const samples = effective.samples ?? cssEasingSamples(effective.value);
  if (!samples || samples.length < 2) return null;
  return [{ value: effective.value, samples: resampleEasing(samples, EASING_SAMPLE_COUNT) }];
}

/** Ceilings for one checkpoint: the top-level ones, then every override that matches it. */
function ceilingsFor(
  budgets: ResolvedBudgets,
  scenarioId: string,
  checkpoint: string,
): { maxDuration: number | null; maxConcurrent: number | null } {
  let maxDuration = budgets.maxDuration ?? null;
  let maxConcurrent = budgets.maxConcurrent ?? null;
  for (const o of budgets.overrides) {
    if (o.scenarios && !matcher(o.scenarios)(scenarioId)) continue;
    if (o.checkpoints && !matcher(o.checkpoints)(checkpoint)) continue;
    if (o.maxDuration !== undefined) maxDuration = o.maxDuration;
    if (o.maxConcurrent !== undefined) maxConcurrent = o.maxConcurrent;
  }
  return { maxDuration, maxConcurrent };
}

function ruleConfigured(budgets: ResolvedBudgets, rule: BudgetRule): boolean {
  switch (rule) {
    case "max-duration":
      return (
        budgets.maxDuration !== undefined ||
        budgets.overrides.some((o) => typeof o.maxDuration === "number")
      );
    case "max-concurrent":
      return (
        budgets.maxConcurrent !== undefined ||
        budgets.overrides.some((o) => typeof o.maxConcurrent === "number")
      );
    case "duration":
      return budgets.durations !== undefined;
    case "easing":
      return budgets.easings !== undefined;
    case "layout-property":
      return budgets.layoutProperties;
  }
}

const ORIGIN_WORD: Record<Checkpoint["window"]["origin"], string> = {
  trigger: "the triggering step",
  "motion-start": "the first animation",
  navigation: "navigation",
};

interface Context {
  budgets: ResolvedBudgets;
  rules: Set<BudgetRule>;
  severity: (rule: BudgetRule) => BudgetSeverity;
  durations: DurationToken[];
  easings: EasingToken[];
  ignoredElement: (key: string) => boolean;
}

function checkMaxDuration(
  ctx: Context,
  scenario: ScenarioResult,
  checkpoint: Checkpoint,
  records: readonly AnimationRecord[],
  limit: number,
): BudgetFinding | null {
  let end = Number.NEGATIVE_INFINITY;
  let last: AnimationRecord[] = [];
  for (const record of records) {
    if (!finiteTimed(record)) continue;
    const interval = animationInterval(record);
    if (!interval) continue;
    if (interval.activeEnd > end + 0.5) {
      end = interval.activeEnd;
      last = [record];
    } else if (Math.abs(interval.activeEnd - end) <= 0.5) last.push(record);
  }
  if (!last.length || end <= limit + ctx.budgets.tolerance.durationMs) return null;
  const elements = [...new Set(last.map((r) => r.element.key))];
  return {
    rule: "max-duration",
    severity: ctx.severity("max-duration"),
    scenario: scenario.key,
    checkpoint: checkpoint.label,
    ...(elements.length === 1 ? { element: elements[0]! } : {}),
    animations: last.map((r) => r.id),
    properties: propertiesOf(last),
    value: ms(end),
    allowed: `at most ${ms(limit)}`,
    time: Math.round(end * 10) / 10,
    message: `Motion runs until ${ms(end)} after ${ORIGIN_WORD[checkpoint.window.origin]}; the budget is ${ms(limit)}. Last to end: ${list(elements.slice(0, 3), "and")}${elements.length > 3 ? ` and ${elements.length - 3} more` : ""}.`,
  };
}

function checkMaxConcurrent(
  ctx: Context,
  scenario: ScenarioResult,
  checkpoint: Checkpoint,
  records: readonly AnimationRecord[],
  limit: number,
): BudgetFinding | null {
  // Each element counts once, however many of its properties or animations run.
  const byElement = new Map<string, { spans: [number, number][]; ids: string[] }>();
  for (const record of records) {
    if (scrollLinked(record) || visibleDuration(record) === null) continue;
    const interval = animationInterval(record);
    if (!interval) continue;
    const end = interval.infinite
      ? Math.max(interval.activeEnd, checkpoint.window.end)
      : interval.activeEnd;
    if (end - interval.activeStart <= OVERLAP_SLACK) continue;
    const entry = byElement.get(record.element.key) ?? { spans: [], ids: [] };
    entry.spans.push([interval.activeStart, end - OVERLAP_SLACK]);
    entry.ids.push(record.id);
    byElement.set(record.element.key, entry);
  }
  const events: { time: number; delta: 1 | -1; key: string }[] = [];
  for (const [key, { spans }] of byElement) {
    spans.sort((a, b) => a[0] - b[0]);
    let [start, end] = spans[0]!;
    for (const [s, e] of spans.slice(1)) {
      if (s <= end) end = Math.max(end, e);
      else {
        events.push({ time: start, delta: 1, key }, { time: end, delta: -1, key });
        [start, end] = [s, e];
      }
    }
    events.push({ time: start, delta: 1, key }, { time: end, delta: -1, key });
  }
  events.sort((a, b) => a.time - b.time || a.delta - b.delta);
  const moving = new Set<string>();
  let peak = 0;
  let peakAt = 0;
  let peakSet: string[] = [];
  for (const e of events) {
    if (e.delta === 1) moving.add(e.key);
    else moving.delete(e.key);
    if (moving.size > peak) {
      peak = moving.size;
      peakAt = e.time;
      peakSet = [...moving];
    }
  }
  if (peak <= limit) return null;
  return {
    rule: "max-concurrent",
    severity: ctx.severity("max-concurrent"),
    scenario: scenario.key,
    checkpoint: checkpoint.label,
    animations: peakSet.flatMap((key) => byElement.get(key)!.ids),
    value: `${peak} elements`,
    allowed: `at most ${limit}`,
    time: Math.round(peakAt * 10) / 10,
    message: `${peak} elements move at once at ${ms(peakAt)}; the budget is ${limit}. Among them: ${list(peakSet.slice(0, 4), "and")}${peakSet.length > 4 ? ` and ${peakSet.length - 4} more` : ""}.`,
  };
}

function tokenLabel(token: { name: string | null }, value: string): string {
  return token.name ?? value;
}

type Draft = Omit<BudgetFinding, "message">;

/**
 * Findings about single animations (duration, easing, layout property) are grouped per element
 * and value, so one transition of `opacity, transform` is one finding, not two. The message is
 * written once the group's properties are known.
 */
class Grouped {
  private readonly groups = new Map<string, { draft: Draft; render: (props: string) => string }>();
  add(draft: Draft, render: (props: string) => string): void {
    const key = `${draft.rule}\u0000${draft.element}\u0000${draft.value}`;
    const existing = this.groups.get(key);
    if (!existing) {
      this.groups.set(key, { draft: { ...draft, animations: [...draft.animations] }, render });
      return;
    }
    existing.draft.animations.push(...draft.animations);
    existing.draft.properties = [
      ...new Set([...(existing.draft.properties ?? []), ...(draft.properties ?? [])]),
    ];
  }
  values(): BudgetFinding[] {
    return [...this.groups.values()].map(({ draft, render }) => ({
      ...draft,
      message: render(list(draft.properties ?? [], "and")),
    }));
  }
}

function checkRecord(
  ctx: Context,
  scenario: ScenarioResult,
  checkpoint: Checkpoint,
  record: AnimationRecord,
  out: Grouped,
): void {
  const base = {
    scenario: scenario.key,
    checkpoint: checkpoint.label,
    element: record.element.key,
    animations: [record.id],
  };
  const props = propertiesOf([record]);
  const element = record.element.key;

  if (ctx.rules.has("layout-property") && record.timing.duration !== 0) {
    const layout = changingProperties(record).filter((p) => LAYOUT_PROPERTY.test(p));
    for (const property of layout) {
      out.add(
        {
          ...base,
          rule: "layout-property",
          severity: ctx.severity("layout-property"),
          properties: [property],
          value: property,
          allowed: "transform or opacity",
        },
        () =>
          `${element} animates ${property}, which lays the page out again on every frame; transform or opacity would not.`,
      );
    }
  }

  if (!finiteTimed(record)) return;
  const duration = visibleDuration(record)!;

  if (ctx.rules.has("duration") && ctx.durations.length) {
    const tolerance = ctx.budgets.tolerance.durationMs;
    if (!ctx.durations.some((t) => Math.abs(t.value - duration) <= tolerance)) {
      const nearest = [...ctx.durations].sort(
        (a, b) => Math.abs(a.value - duration) - Math.abs(b.value - duration),
      )[0]!;
      const allowed = list(ctx.durations.map((t) => tokenLabel(t, ms(t.value))));
      out.add(
        {
          ...base,
          rule: "duration",
          severity: ctx.severity("duration"),
          properties: props,
          value: ms(duration),
          allowed,
        },
        (p) =>
          `${element} animates ${p ? `${p} ` : ""}for ${ms(duration)}; allowed: ${allowed}. Nearest: ${nearest.name ? `${nearest.name} (${ms(nearest.value)})` : ms(nearest.value)}.`,
      );
    }
  }

  if (ctx.rules.has("easing") && ctx.easings.length) {
    const curves = curveOf(record);
    if (!curves) return;
    const tolerance = ctx.budgets.tolerance.easing;
    for (const curve of curves) {
      const ranked = ctx.easings
        .map((t) => ({ t, deviation: compareEasingSamples(t.samples, curve.samples).maxDeviation }))
        .sort((a, b) => a.deviation - b.deviation);
      const best = ranked[0]!;
      if (best.deviation <= tolerance) continue;
      const allowed = list(ctx.easings.map((t) => tokenLabel(t, t.value)));
      out.add(
        {
          ...base,
          rule: "easing",
          severity: ctx.severity("easing"),
          properties: props,
          value: curve.value,
          allowed,
        },
        (p) =>
          `${element} eases ${p || "its animation"} with ${curve.value}, ${describeEasingShape(curve.samples)}; allowed: ${allowed}. Nearest: ${tokenLabel(best.t, best.t.value)}, ${best.deviation.toFixed(2)} away.`,
      );
    }
  }
}

/**
 * Checks a capture against the motion budgets of a config. Returns null when no budget is
 * configured. Animations of ignored scenarios and elements are left out; scroll-linked animations
 * count only for `layout-property`, loops only for `max-concurrent` and `layout-property`.
 */
export function checkBudgets(bundle: CaptureBundle, budgets: ResolvedBudgets): BudgetResult | null {
  if (!budgetsConfigured(budgets)) return null;
  const severity = (rule: BudgetRule): BudgetSeverity => {
    const s = budgets.severity[rule] ?? "warning";
    return s === "off" ? "info" : s;
  };
  const rules = BUDGET_RULES.filter(
    (rule) => budgets.severity[rule] !== "off" && ruleConfigured(budgets, rule),
  );
  const ignoredScenario = matcher(budgets.ignore.scenarios);
  const ctx: Context = {
    budgets,
    rules: new Set(rules),
    severity,
    durations: budgets.durations
      ? Array.isArray(budgets.durations)
        ? budgets.durations.map((value) => ({ name: null, value }))
        : Object.entries(budgets.durations).map(([name, value]) => ({ name, value }))
      : [],
    easings: (budgets.easings
      ? Array.isArray(budgets.easings)
        ? budgets.easings.map((value) => ({ name: null, value }))
        : Object.entries(budgets.easings).map(([name, value]) => ({ name, value }))
      : []
    ).map((t) => ({ ...t, samples: cssEasingSamples(t.value)! })),
    ignoredElement: matcher(budgets.ignore.elements),
  };

  const findings: BudgetFinding[] = [];
  const checked = { scenarios: 0, checkpoints: 0, animations: 0 };
  for (const scenario of bundle.scenarios) {
    if (ignoredScenario(scenario.id)) continue;
    checked.scenarios++;
    for (const checkpoint of scenario.checkpoints) {
      checked.checkpoints++;
      const records = checkpoint.animations.filter((r) => !ctx.ignoredElement(r.element.key));
      checked.animations += records.length;
      const { maxDuration, maxConcurrent } = ceilingsFor(budgets, scenario.id, checkpoint.label);
      if (ctx.rules.has("max-duration") && maxDuration !== null) {
        const f = checkMaxDuration(ctx, scenario, checkpoint, records, maxDuration);
        if (f) findings.push(f);
      }
      if (ctx.rules.has("max-concurrent") && maxConcurrent !== null) {
        const f = checkMaxConcurrent(ctx, scenario, checkpoint, records, maxConcurrent);
        if (f) findings.push(f);
      }
      const grouped = new Grouped();
      for (const record of records) checkRecord(ctx, scenario, checkpoint, record, grouped);
      findings.push(
        ...grouped
          .values()
          .sort(
            (a, b) =>
              BUDGET_RULES.indexOf(a.rule) - BUDGET_RULES.indexOf(b.rule) ||
              (a.element ?? "").localeCompare(b.element ?? ""),
          ),
      );
    }
  }
  const counts: Record<BudgetSeverity, number> = { critical: 0, warning: 0, info: 0 };
  for (const f of findings) counts[f.severity]++;
  const failed = findings.some((f) => RANK[f.severity] >= RANK[budgets.failOn]);
  return {
    status: failed ? "failed" : "passed",
    failOn: budgets.failOn,
    rules,
    checked,
    counts,
    findings,
  };
}

/** Exit code contribution of a budget check: 1 when it failed, else 0. */
export function budgetExitCode(result: BudgetResult | null | undefined): 0 | 1 {
  return result?.status === "failed" ? 1 : 0;
}
