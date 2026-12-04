/**
 * The example projects in examples/ and the change each one's README suggests trying. The unit
 * tests check that the READMEs show these edits and findings; the integration tests make each
 * edit in a real capture and check that MotionPR reports it.
 */
export interface ExampleProject {
  /** Directory under examples/. */
  name: string;
  /** Engines whose baselines are committed and compared in CI (.github/workflows/examples.yml). */
  baselines: readonly ("chromium" | "firefox" | "webkit")[];
  /** Adapters the config must require, matching the engines the project depends on. */
  adapters: readonly string[];
  /** The edit the README suggests: replace `from` with `to` in `file`. */
  tryIt: { file: string; from: string; to: string };
  /** Findings the edit produces in every engine (patterns over difference titles). */
  finds: readonly RegExp[];
}

export const EXAMPLE_PROJECTS: readonly ExampleProject[] = [
  {
    name: "plain-html",
    baselines: ["chromium"],
    adapters: [],
    tryIt: {
      file: "site/styles.css",
      from: "--panel-duration: 320ms;",
      to: "--panel-duration: 560ms;",
    },
    finds: [
      /^css-transition “transform” on menu-panel: Duration 320ms → 560ms \(\+240ms, \+75%\)$/,
    ],
  },
  {
    name: "react-gsap",
    baselines: ["chromium"],
    adapters: ["gsap"],
    tryIt: { file: "src/App.tsx", from: "stagger: 0.08", to: "stagger: 0.16" },
    finds: [/^Stagger interval 80ms → 160ms across 4 elements$/],
  },
  {
    name: "astro-lenis",
    baselines: ["chromium"],
    adapters: ["lenis"],
    tryIt: { file: "src/scripts/scroll.ts", from: "lerp: 0.1 ", to: "lerp: 0.05 " },
    finds: [
      /^Lenis scroll: Scroll setting lerp: 0\.1 → 0\.05$/,
      /^Lenis scroll: Scroll takes \d+ms → \d+ms to settle \(\+\d+ms\)$/,
    ],
  },
];
