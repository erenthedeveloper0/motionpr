import { copyFile, mkdir, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  ASSET_FILE_PATTERN,
  ASSET_ID_PATTERN,
  MOTIONPR_VERSION,
  REPORT_SCHEMA_VERSION,
  MotionprError,
  previewsMarkdown,
  serializeJsonForHtml,
  type BudgetResult,
  type CaptureBundle,
  type ComparisonResult,
  type ReportData,
  type ReportPreview,
  type SkippedPreview,
} from "@motionpr/core";
import { PREVIEWS_DIR, writePreviews, type PreviewOptions } from "./previews.ts";

/** Placeholder the viewer template carries inside `<script id="motionpr-report-data">`. */
export const REPORT_DATA_PLACEHOLDER = "__MOTIONPR_REPORT_DATA__";
/**
 * The full element is matched so the placeholder text can never be confused with app code.
 * Whitespace inside the element is allowed: formatters wrap it onto separate lines.
 */
const DATA_ELEMENT =
  /<script id="motionpr-report-data" type="application\/json">\s*__MOTIONPR_REPORT_DATA__\s*<\/script>/;
export const REPORT_ASSETS_DIR = "assets";
/** The Markdown summary written next to a report, with its animated previews. */
export const REPORT_MARKDOWN_FILE = "summary.md";

export interface ReportSource<T> {
  dir: string;
  value: T;
}

export interface GenerateReportOptions {
  /** Directory to write index.html and assets/ into. Its previous assets/ folder is replaced. */
  outputDir: string;
  /** Contents of the built viewer template (single-file HTML). */
  template: string;
  candidate: ReportSource<CaptureBundle>;
  baseline?: ReportSource<CaptureBundle> | null;
  comparison?: ReportSource<ComparisonResult> | null;
  project?: string;
  notes?: string[];
  /** The candidate checked against the configured motion budgets (`checkBudgets`). */
  budgets?: BudgetResult | null;
  /**
   * Animated previews of the changed checkpoints of a comparison, written to `previews/`. None
   * when absent, null, without a comparison or with `max: 0`.
   */
  previews?: PreviewOptions | null;
  /**
   * Markdown written to `summary.md` next to `index.html`, followed by the previews (with links
   * that open the report at each one). No `summary.md` when absent.
   */
  summary?: string;
}

export interface GeneratedReport {
  indexPath: string;
  assets: number;
  bytes: number;
  /** The animated previews written to `previews/`, most severe first. */
  previews: ReportPreview[];
  /** Changed checkpoints without a preview, and why. */
  skippedPreviews: SkippedPreview[];
  /** `summary.md`, when a summary was given. */
  summaryPath: string | null;
}

async function copyAssets<T extends { assets: Record<string, { file: string }> }>(
  source: ReportSource<T>,
  outputDir: string,
  copied: Set<string>,
): Promise<T> {
  const assets: Record<string, { file: string }> = {};
  for (const [id, asset] of Object.entries(source.value.assets)) {
    // Never trust paths from capture data: they may come from an untrusted CI artifact.
    if (!ASSET_ID_PATTERN.test(id) || !ASSET_FILE_PATTERN.test(asset.file)) {
      throw new MotionprError(
        "REPORT_FAILED",
        `Refusing unsafe asset reference "${id}" → "${asset.file}".`,
        {
          hint: "The capture was modified or corrupted. Re-create it with `motionpr capture`.",
        },
      );
    }
    // Asset ids are content hashes, so identical frames from both captures are copied once.
    const target = `${REPORT_ASSETS_DIR}/${id}`;
    if (!copied.has(id)) {
      await copyFile(join(source.dir, asset.file), join(outputDir, target));
      copied.add(id);
    }
    assets[id] = { ...asset, file: target };
  }
  return { ...source.value, assets } as T;
}

/**
 * Copies every referenced screenshot into `<outputDir>/assets/` (replacing a previous assets/
 * folder) and returns the report data with asset paths rewritten relative to `outputDir`.
 */
export async function writeReportAssets(
  options: Omit<GenerateReportOptions, "template">,
): Promise<ReportData> {
  const { outputDir } = options;
  await mkdir(outputDir, { recursive: true });
  await rm(join(outputDir, REPORT_ASSETS_DIR), { recursive: true, force: true });
  await mkdir(join(outputDir, REPORT_ASSETS_DIR), { recursive: true });

  const copied = new Set<string>();
  const candidate = await copyAssets(options.candidate, outputDir, copied);
  const baseline = options.baseline ? await copyAssets(options.baseline, outputDir, copied) : null;
  const comparison = options.comparison
    ? await copyAssets(options.comparison, outputDir, copied)
    : null;
  return {
    kind: "motionpr-report",
    schemaVersion: REPORT_SCHEMA_VERSION,
    motionprVersion: MOTIONPR_VERSION,
    generatedAt: new Date().toISOString(),
    project: options.project ?? candidate.project.name,
    mode: baseline && comparison ? "comparison" : "capture",
    baseline,
    candidate,
    comparison,
    notes: options.notes ?? [],
    ...(options.budgets ? { budgets: options.budgets } : {}),
  };
}

/**
 * Writes an offline, self-contained HTML report: the viewer application with the report data
 * embedded as inert JSON, plus referenced screenshots in `assets/`. No network access is needed
 * to open it, and report data is never executed as code.
 */
export async function generateReport(options: GenerateReportOptions): Promise<GeneratedReport> {
  const matches = options.template.match(new RegExp(DATA_ELEMENT.source, "g")) ?? [];
  if (matches.length !== 1) {
    throw new MotionprError(
      "REPORT_FAILED",
      "The report template is missing its data placeholder.",
      {
        hint: "Rebuild MotionPR (pnpm build) or reinstall the package.",
      },
    );
  }
  const data = await writeReportAssets(options);
  // Replace via a function so `$` sequences in the JSON are never interpreted as patterns.
  const html = options.template.replace(
    DATA_ELEMENT,
    () =>
      `<script id="motionpr-report-data" type="application/json">${serializeJsonForHtml(data)}</script>`,
  );
  const indexPath = join(options.outputDir, "index.html");
  await writeFile(indexPath, html);
  const assets = new Set([
    ...Object.keys(data.candidate.assets),
    ...Object.keys(data.baseline?.assets ?? {}),
    ...Object.keys(data.comparison?.assets ?? {}),
  ]);
  const { previews, skipped } =
    options.previews && options.previews.max > 0 && options.baseline && options.comparison
      ? await writePreviews({
          outputDir: options.outputDir,
          baseline: options.baseline,
          candidate: options.candidate,
          comparison: options.comparison.value,
          options: options.previews,
        })
      : await rm(join(options.outputDir, PREVIEWS_DIR), { recursive: true, force: true }).then(
          () => ({ previews: [], skipped: [] }),
        );
  const summaryPath = join(options.outputDir, REPORT_MARKDOWN_FILE);
  if (options.summary !== undefined) {
    const section = previewsMarkdown(previews, skipped);
    await writeFile(
      summaryPath,
      section ? `${options.summary.trimEnd()}\n\n${section}` : options.summary,
    );
  } else await rm(summaryPath, { force: true });
  return {
    indexPath,
    assets: assets.size,
    bytes: (await stat(indexPath)).size,
    previews,
    skippedPreviews: skipped,
    summaryPath: options.summary !== undefined ? summaryPath : null,
  };
}

export { PREVIEWS_DIR, type PreviewOptions } from "./previews.ts";
export {
  REPORT_SUMMARY_FILE,
  readBrowserReportSummaries,
  writeBrowserIndex,
  writeBrowserReportSummary,
  type BrowserReportSummary,
} from "./browser-index.ts";
