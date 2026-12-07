/**
 * `@erenthedeveloper0/motionpr/motion`: browser-side instrumentation for Motion (the library
 * formerly Framer Motion). Safe to ship in production bundles: without a capturing MotionPR agent
 * in the page it installs nothing. Does not import or bundle Motion: it listens on the inspector
 * hook Motion reports its animations to (`globalThis.__MOTION_INSPECT__`).
 *
 * @example
 * import { version } from "motion/package.json";
 * import { createMotionInstrumentation } from "@erenthedeveloper0/motionpr/motion";
 *
 * createMotionInstrumentation({ version });
 */
export {
  createMotionInstrumentation,
  createMotionInstrumentation as default,
  SUPPORTED_MOTION_RANGE,
} from "@motionpr/motion";
export type {
  MotionInspectRecord,
  MotionInstrumentation,
  MotionInstrumentationOptions,
} from "@motionpr/motion";
