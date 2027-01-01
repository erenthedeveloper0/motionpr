/**
 * The configuration of the reduced-motion audit's second capture (docs/configuration/accessibility.md).
 */
import { AUDIT_LOAD_CHECKPOINT, type ResolvedConfig } from "@motionpr/core";

/**
 * The config the audit captures with: the run's own, with `prefers-reduced-motion: reduce`, and
 * without anything the audit does not read. Capture steps take no filmstrip and no settled
 * screenshot, whatever the step or `capture.frames` asks for; the audit reads the recorded motion
 * only. Steps are otherwise kept as they are (a `screenshot` step still settles the page and takes
 * its picture), so the scenario reaches each checkpoint as the full-motion capture did. Scenarios
 * that do not begin with a `capture` step get one at page load (`AUDIT_LOAD_CHECKPOINT`), where
 * motion that plays on its own is seen.
 */
export function reducedMotionConfig(config: ResolvedConfig): ResolvedConfig {
  return {
    ...config,
    browser: { ...config.browser, reducedMotion: "reduce" },
    capture: {
      ...config.capture,
      frames: { ...config.capture.frames, enabled: false },
      // The audit has no rule for what moves inside a picture.
      pixelMotion: false,
    },
    scenarios: config.scenarios.map((scenario) => {
      const steps = scenario.steps.map((step) =>
        step.type === "capture" ? { ...step, frames: false, screenshot: false } : step,
      );
      return {
        ...scenario,
        steps:
          steps[0]?.type === "capture"
            ? steps
            : [
                {
                  type: "capture" as const,
                  label: AUDIT_LOAD_CHECKPOINT,
                  frames: false,
                  screenshot: false,
                },
                ...steps,
              ],
      };
    }),
  };
}
