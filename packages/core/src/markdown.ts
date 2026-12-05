import type { BudgetResult, BudgetSeverity } from "./budgets.ts";
import { browserLabel, captureBrowser } from "./browsers.ts";
import type { CaptureBundle } from "./schema/capture.ts";
import type { ComparisonResult, Severity } from "./schema/comparison.ts";

/** Escapes text for Markdown tables/HTML (labels come from the captured page). */
export function mdEscape(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\|/g, "\\|")
    .replace(/\r?\n/g, " ");
}

const MD_ICON: Record<Severity, string> = {
  critical: "🔴",
  warning: "🟠",
  uncertain: "🟣",
  info: "🔵",
};

/** GitHub-flavoured Markdown summary (used for $GITHUB_STEP_SUMMARY and --format markdown). */
export function comparisonMarkdown(
  result: ComparisonResult,
  options: {
    artifactName?: string;
    capture?: CaptureBundle;
    /** The base commit the run compared with (`motionpr run --against`). */
    against?: { ref: string; commit: string };
  } = {},
): string {
  const s = result.summary;
  const failed = s.status === "failed";
  const lines: string[] = [];
  const engines = result.crossBrowser
    ? `${browserLabel(result.baseline.browserName)} → ${browserLabel(result.candidate.browserName)} (cross-browser)`
    : browserLabel(result.candidate.browserName);
  lines.push(
    `## MotionPR · ${mdEscape(engines)} · ${failed ? "motion regression detected" : s.highestSeverity ? "motion changes within thresholds" : "no motion changes"}`,
  );
  lines.push("");
  if (options.against)
    lines.push(
      `Compared with \`${mdEscape(options.against.ref)}\` (\`${mdEscape(options.against.commit.slice(0, 7))}\`), built and captured in this run.`,
      "",
    );
  lines.push("| Result | Critical | Warning | Uncertain | Info |");
  lines.push("|---|---:|---:|---:|---:|");
  lines.push(
    `| ${failed ? "❌ Failed" : "✅ Passed"} (fail on \`${result.failOn}\`) | ${s.counts.critical} | ${s.counts.warning} | ${s.counts.uncertain} | ${s.counts.info} |`,
  );
  lines.push("");
  lines.push("| Scenario | Status | Changes |");
  lines.push("|---|---|---|");
  for (const sc of result.scenarios) {
    const diffs = result.differences.filter((d) => d.scenarioKey === sc.key);
    const icon = sc.severity ? MD_ICON[sc.severity] : "✅";
    lines.push(`| ${icon} \`${mdEscape(sc.key)}\` | ${sc.status} | ${diffs.length} |`);
  }
  lines.push("");
  const top = result.differences.slice(0, 50);
  if (top.length) {
    lines.push(
      `<details${failed ? " open" : ""}><summary>Differences (${result.differences.length})</summary>`,
    );
    lines.push("");
    for (const d of top) {
      lines.push(
        `- ${MD_ICON[d.severity]} **${d.severity}** \`${mdEscape(d.scenarioKey)}\`${d.checkpoint ? ` › ${mdEscape(d.checkpoint)}` : ""}: ${mdEscape(d.title)}${d.measurement !== "measured" ? ` _(${d.measurement})_` : ""}`,
      );
    }
    if (result.differences.length > top.length)
      lines.push(`- …and ${result.differences.length - top.length} more in the report`);
    lines.push("");
    lines.push("</details>");
    lines.push("");
  }
  lines.push(
    `<sub>Baseline \`${mdEscape(result.baseline.id)}\` (${mdEscape(result.baseline.browser)}, ${mdEscape(result.baseline.platform)}) → current \`${mdEscape(result.candidate.id)}\` (${mdEscape(result.candidate.browser)}, ${mdEscape(result.candidate.platform)}). ${options.artifactName ? `Download the \`${mdEscape(options.artifactName)}\` artifact and open \`index.html\` for the interactive report.` : ""}</sub>`,
  );
  return `${lines.join("\n")}\n`;
}

export function captureMarkdown(bundle: CaptureBundle, note: string): string {
  const lines = [
    `## MotionPR · ${mdEscape(browserLabel(captureBrowser(bundle)))} · capture only`,
    "",
    note,
    "",
    "| Scenario | Status | Checkpoints | Animations |",
    "|---|---|---:|---:|",
  ];
  for (const s of bundle.scenarios) {
    lines.push(
      `| \`${mdEscape(s.key)}\` | ${s.status} | ${s.checkpoints.length} | ${s.checkpoints.reduce((n, c) => n + c.animations.length, 0)} |`,
    );
  }
  return `${lines.join("\n")}\n`;
}

/** Most budget findings listed in a Markdown summary; the report and `--json` have all of them. */
const BUDGET_ROWS = 30;

/** Markdown section for a capture checked against the motion budgets. */
export function budgetsMarkdown(result: BudgetResult): string {
  const counts = (["critical", "warning", "info"] as BudgetSeverity[])
    .filter((s) => result.counts[s])
    .map((s) => `${MD_ICON[s]} ${result.counts[s]} ${s}`)
    .join(" · ");
  const lines = [
    `### Motion budgets · ${result.status === "failed" ? "over budget" : result.findings.length ? "within the failing threshold" : "within budget"}`,
    "",
    `${result.checked.checkpoints} checkpoint${result.checked.checkpoints === 1 ? "" : "s"} and ${result.checked.animations} animation${result.checked.animations === 1 ? "" : "s"} checked against ${result.rules.map((r) => `\`${r}\``).join(", ") || "no rule"}${counts ? `: ${counts}` : ""}. Fails on: ${result.failOn}.`,
  ];
  if (result.findings.length) {
    lines.push("", "| | Rule | Where | Found | Allowed |", "|---|---|---|---|---|");
    for (const f of result.findings.slice(0, BUDGET_ROWS)) {
      lines.push(
        `| ${MD_ICON[f.severity]} | \`${f.rule}\` | \`${mdEscape(f.scenario)}\` › ${mdEscape(f.checkpoint)}${f.element ? ` · \`${mdEscape(f.element)}\`` : ""} | ${mdEscape(f.value)} | ${mdEscape(f.allowed)} |`,
      );
    }
    if (result.findings.length > BUDGET_ROWS)
      lines.push("", `${result.findings.length - BUDGET_ROWS} more in the report.`);
  }
  return `${lines.join("\n")}\n`;
}
