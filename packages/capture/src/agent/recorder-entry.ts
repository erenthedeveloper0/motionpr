import { createRecorder } from "./recorder.ts";

// Entry point for the scenario recorder (IIFE), injected after the agent by `motionpr record`
// only. Captures never load it.
Object.defineProperty(window, "__MOTIONPR_RECORDER__", {
  value: createRecorder(window),
  configurable: false,
  enumerable: false,
  writable: false,
});
