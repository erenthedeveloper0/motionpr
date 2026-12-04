// @ts-check
import { defineConfig } from "@erenthedeveloper0/motionpr";

// Orbit is plain HTML, CSS and a little JavaScript: everything MotionPR records here comes from
// the browser itself (CSS transitions, CSS animations and element.animate()), so no adapter is
// needed. The committed baselines cover Chromium, Firefox and WebKit:
//   npx motionpr run --browser all
export default defineConfig({
  project: { name: "Orbit · plain HTML" },
  baseURL: "http://127.0.0.1:4180",

  webServer: {
    command: "npm start",
    url: "http://127.0.0.1:4180",
    reuseExistingServer: !process.env.CI,
  },

  browser: {
    viewport: { width: 960, height: 600 },
  },

  scenarios: [
    {
      id: "entrance",
      name: "Hero and project cards enter on load",
      steps: [{ type: "capture", label: "loaded" }],
    },
    {
      id: "menu",
      name: "Menu panel opens, Escape closes it",
      steps: [
        { type: "waitForAnimations" },
        { type: "click", selector: "[data-testid=menu-toggle]" },
        { type: "capture", label: "open" },
        { type: "press", key: "Escape" },
        { type: "capture", label: "closed" },
      ],
    },
    {
      id: "tasks",
      name: "Checklist rows stagger in (Web Animations)",
      steps: [
        { type: "waitForAnimations" },
        { type: "click", selector: "[data-testid=show-tasks]" },
        { type: "capture", label: "shown" },
      ],
    },
    {
      id: "card-hover",
      name: "Project card lifts on hover",
      steps: [
        { type: "waitForAnimations" },
        { type: "move", x: 8, y: 580 },
        { type: "hover", selector: "[data-testid=card-2]" },
        { type: "capture", label: "hovered" },
      ],
    },
  ],

  capture: {
    // A lean filmstrip (12 frames a second, at most 18 per checkpoint) keeps the committed
    // baseline small: frames are PNGs, and every one is stored in the repository.
    frames: { fps: 12, maxFrames: 18 },
  },

  comparison: {
    // Fail on every change that deserves a review (a duration, an easing, a stagger, the
    // pixels), not only on motion that disappeared.
    failOn: "warning",
  },
});
