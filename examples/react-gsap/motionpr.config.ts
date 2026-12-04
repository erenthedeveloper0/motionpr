import { defineConfig } from "@erenthedeveloper0/motionpr";

// Lumen is a React app animated with GSAP. GSAP writes inline styles from its own ticker, which
// browsers do not list in document.getAnimations(), so src/main.tsx registers the GSAP adapter
// and the adapter is required below: a page that stops registering it fails the capture instead
// of silently recording nothing.
export default defineConfig({
  project: { name: "Lumen · React + GSAP" },
  baseURL: "http://127.0.0.1:4173",

  // MotionPR captures the production build (vite build + vite preview): the code your users get,
  // without development-only behaviour such as React StrictMode's second effect run.
  webServer: {
    command: "npm start",
    url: "http://127.0.0.1:4173",
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
  },

  browser: {
    viewport: { width: 960, height: 600 },
    colorScheme: "dark",
  },

  adapters: [{ name: "gsap", required: true }],

  scenarios: [
    {
      id: "intro",
      name: "Hero timeline plays on load",
      steps: [{ type: "capture", label: "played" }],
    },
    {
      id: "work",
      name: "Work cards stagger in",
      steps: [
        { type: "waitForAnimations" },
        { type: "click", selector: "[data-testid=show-work]" },
        { type: "capture", label: "revealed" },
      ],
    },
    {
      id: "cart",
      name: "Cart drawer slides in and out",
      steps: [
        { type: "waitForAnimations" },
        { type: "click", selector: "[data-testid=cart-open]" },
        { type: "capture", label: "open" },
        { type: "click", selector: "[data-testid=cart-close]" },
        { type: "capture", label: "closed" },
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
