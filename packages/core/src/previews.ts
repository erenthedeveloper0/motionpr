import type { Severity } from "./schema/comparison.ts";

/** An animated preview of a changed checkpoint, written next to a report. */
export interface ReportPreview {
  /** Path relative to the report directory, e.g. `previews/01-menu-desktop-open.png`. */
  file: string;
  /** Scenario key, `<scenario id>@<viewport>`. */
  scenario: string;
  /** Checkpoint label. */
  checkpoint: string;
  severity: Severity | null;
  /** Window time (ms) at which the two sides' frames differ most; report links open there. */
  time: number;
  width: number;
  height: number;
  /** Frames in the animation. */
  frames: number;
  bytes: number;
}

/** Why a changed checkpoint got no preview. */
export type PreviewSkipReason = "no-frames" | "jpeg-frames" | "limit";

export interface SkippedPreview {
  scenario: string;
  checkpoint: string;
  severity: Severity | null;
  reason: PreviewSkipReason;
}
