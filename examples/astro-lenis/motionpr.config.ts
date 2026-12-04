import { defineConfig } from "@erenthedeveloper0/motionpr";

// Field Notes is an Astro site that scrolls with Lenis. Lenis is a scroll engine, not an
// animation timeline, so MotionPR records where the page actually was, frame by frame, and
// compares distance, settle time, progress curve, peak velocity and overshoot. The sections'
// fade-ups are ordinary CSS transitions and are recorded on their own.
export default defineConfig({
  project: { name: "Field Notes · Astro + Lenis" },
  baseURL: "http://127.0.0.1:4321",

  // The production build (astro build + astro preview), as visitors get it.
  webServer: {
    command: "npm start",
    url: "http://127.0.0.1:4321",
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
    // Astro collects anonymous usage data unless told not to. MotionPR runs never send any.
    env: { ASTRO_TELEMETRY_DISABLED: "1" },
  },

  browser: {
    viewport: { width: 960, height: 600 },
  },

  adapters: [{ name: "lenis", required: true }],

  scenarios: [
    {
      id: "journal-link",
      name: "Nav link smooth-scrolls to the journal (Lenis anchors)",
      steps: [
        { type: "waitForAnimations" },
        { type: "click", selector: "[data-testid=nav-journal]" },
        { type: "waitForScrollSettled" },
        { type: "capture", label: "journal" },
      ],
    },
    {
      id: "wheel",
      name: "Wheel scrolling through Lenis reveals the routes",
      steps: [
        { type: "waitForAnimations" },
        { type: "wheel", deltaY: 480, steps: 6, interval: 24 },
        { type: "waitForScrollSettled" },
        { type: "capture", label: "routes" },
      ],
    },
  ],

  capture: {
    frames: { fps: 12, maxFrames: 18 },
  },

  comparison: {
    failOn: "warning",
  },
});
