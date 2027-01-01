export {
  MOTIONPR_DOCS_URL,
  MOTIONPR_INSTALL_SPEC,
  MOTIONPR_PACKAGE,
  MOTIONPR_REPOSITORY,
  MOTIONPR_VERSION,
  distTagFor,
} from "./version.ts";

// Errors
export {
  ConfigError,
  MotionprError,
  SchemaError,
  formatIssuePath,
  isMotionprError,
  type ConfigIssue,
  type MotionprErrorCode,
} from "./errors.ts";

// Browsers
export * from "./browsers.ts";

// Configuration
export * from "./config/schema.ts";
export {
  defineConfig,
  defineScenario,
  defineSteps,
  type ConfigContext,
  type ConfigFactory,
} from "./config/define.ts";
export {
  configHash,
  deepMerge,
  effectiveBaseURL,
  joinUrl,
  resolveConfig,
  resolveViewports,
  scenarioUrl,
  scenarioViewports,
  stableStringify,
  webServers,
  type ResolveConfigOptions,
} from "./config/resolve.ts";

// Schemas
export * from "./schema/capture.ts";
export * from "./schema/comparison.ts";
export * from "./schema/report.ts";
export {
  CAPTURE_MIGRATIONS,
  COMPARISON_MIGRATIONS,
  parseCaptureBundle,
  parseComparisonResult,
} from "./schema/parse.ts";

// Values, easing, identity, timeline
export * from "./timeline.ts";
export * from "./spring.ts";
export { MOVE_EPSILON, onEngineClock, scrollVelocities, velocities } from "./scroll.ts";
export * from "./values.ts";
export * from "./easing/index.ts";
export * from "./identity.ts";
export * from "./protocol.ts";
export * from "./adapter-contract.ts";

// Filtered captures
export {
  captureSelectionSchema,
  captureShardSchema,
  describeSelection,
  parseShard,
  scenarioPatterns,
  selectionCovers,
  selectionOf,
  shardRange,
  withoutShard,
  type CaptureSelection,
  type CaptureShard,
} from "./selection.ts";

// Motion budgets
export {
  budgetsConfigured,
  type BudgetFinding,
  type BudgetResult,
  type BudgetSeverity,
} from "./budgets.ts";

// Motion accessibility audit (reduced motion)
export {
  ACCESSIBILITY_WCAG,
  AUDIT_LOAD_CHECKPOINT,
  accessibilityCounts,
  accessibilityEnabled,
  accessibilityFindingSchema,
  accessibilityResultSchema,
  accessibilityStatus,
  mergeAccessibilityResults,
  type AccessibilityFinding,
  type AccessibilityResult,
  type AccessibilitySeverity,
} from "./accessibility.ts";

// Merging captures (shards, partial captures into a baseline)
export {
  absorbPartialCapture,
  mergeShardBundles,
  orderShards,
  referencedAssets,
  writeCombinedCapture,
  type AbsorbedCapture,
  type CapturePart,
} from "./merge.ts";

// Markdown summaries
export {
  accessibilityMarkdown,
  budgetsMarkdown,
  captureMarkdown,
  comparisonMarkdown,
  mdEscape,
  previewsMarkdown,
  previewsNote,
} from "./markdown.ts";
// Animated previews and report links
export type { PreviewSkipReason, ReportPreview, SkippedPreview } from "./previews.ts";
export { parseReportLink, reportLinkHash, type ReportLink } from "./report-link.ts";

// Storage & privacy
export * from "./storage.ts";
export { contentId, sha256 } from "./hash.ts";
export { redactUrl, serializeJsonForHtml } from "./redact.ts";
export { isVersionRange, versionSatisfies } from "./semver.ts";
