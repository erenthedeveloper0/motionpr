---
title: Example projects
description: Three runnable projects (plain HTML, React with GSAP, Astro with Lenis) with scenarios, baselines from CI and a change to try in each.
---

# Example projects

The repository's
[`examples/`](https://github.com/erenthedeveloper0/motionpr/tree/main/examples) folder holds three
small sites set up the way a project uses MotionPR: a config with scenarios, a web server MotionPR
starts on its own, a baseline committed next to the code, and a CI job that compares every pull
request against it. Each one is a standalone npm project (unreleased, after `0.5.0-alpha`).

| Example                                                                                     | Stack                                 | What MotionPR checks                                                                                       |
| ------------------------------------------------------------------------------------------- | ------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| [plain-html](https://github.com/erenthedeveloper0/motionpr/tree/main/examples/plain-html)   | One HTML page, no build step          | CSS transitions (a menu panel, a hover), CSS animations with a stagger, Web Animations (a checklist)       |
| [react-gsap](https://github.com/erenthedeveloper0/motionpr/tree/main/examples/react-gsap)   | React 19, GSAP 3 with `useGSAP`, Vite | A named GSAP timeline with labels, a staggered reveal, a drawer that slides in and out (GSAP adapter)      |
| [astro-lenis](https://github.com/erenthedeveloper0/motionpr/tree/main/examples/astro-lenis) | Astro 7, Lenis                        | Smooth scrolling from an anchor link and from the mouse wheel, scroll-revealed transitions (Lenis adapter) |

## Run one

```bash
git clone https://github.com/erenthedeveloper0/motionpr.git
cp -r motionpr/examples/react-gsap my-motion-example
cd my-motion-example
npm install
npx motionpr install          # the Chromium build MotionPR captures with
npx motionpr capture          # every scenario, on your machine
npx motionpr baseline accept --yes
```

The last step replaces the committed baseline with one from your machine. The committed one comes
from CI on Linux; timing is the same everywhere, but text renders differently on each operating
system, and every example fails on pixel changes too (`comparison.failOn: "warning"`).

Then make the change the example's README suggests and compare:

```bash
npx motionpr run              # exit code 1: the change is found
npx motionpr report --open    # see it frame by frame
```

| Example     | Change to try                                            | What MotionPR reports                                                                           |
| ----------- | -------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| plain-html  | `--panel-duration: 320ms` → `560ms` in `site/styles.css` | _css-transition “transform” on menu-panel: Duration 320ms → 560ms (+240ms, +75%)_               |
| react-gsap  | `stagger: 0.08` → `0.16` in `src/App.tsx`                | _Stagger interval 80ms → 160ms across 4 elements_                                               |
| astro-lenis | `lerp: 0.1` → `0.05` in `src/scripts/scroll.ts`          | _Lenis scroll: Scroll setting lerp: 0.1 → 0.05_, and how much longer the scroll takes to settle |

## What each one shows

- **plain-html** has no framework and no adapter: MotionPR reads CSS transitions, CSS animations
  and Web Animations from the browser itself. The scenarios cover a page load (a staggered
  entrance), a menu that opens and closes (two checkpoints in one scenario), rows added with
  `element.animate()`, and a hover. See [Native CSS](../integrations/native-css.md) and
  [Web Animations API](../integrations/web-animations.md).
- **react-gsap** registers the GSAP adapter once, in the entry, before React renders. Its hero
  timeline has an `id` and labels, so findings name it (`hero-intro@title`); the work cards are one
  staggered tween; the cart drawer is two tweens that GSAP owns, so no CSS transform competes with
  `xPercent`. MotionPR captures the production build (`vite build` and `vite preview`), the code
  users get. See [GSAP](../integrations/gsap.md).
- **astro-lenis** attaches the Lenis adapter to the page's Lenis instance. One scenario follows an
  in-page link (`anchors: true`), one scrolls with the mouse wheel; both wait for the scroll to
  settle before the checkpoint. Sections fade in through CSS transitions when they scroll into
  view. See [Lenis](../integrations/lenis.md).

## In CI

[The Examples workflow](https://github.com/erenthedeveloper0/motionpr/blob/main/.github/workflows/examples.yml)
runs each example the way the workflow `motionpr init --github` writes runs a project:
`motionpr install --with-deps`, then `motionpr run --ci` against the committed baseline. It uses
the MotionPR built from the same commit, so a change to MotionPR that alters what an example
records fails there. Every run uploads the capture and the report as artifacts; the baselines in
the repository are captures from that job, approved with `motionpr baseline accept --from`, as
[Baseline management](../ci/baseline-management.md#capturing-the-baseline-where-ci-runs)
describes.

The repository's integration tests also run all three in Chromium, Firefox and WebKit: two runs of
one build must agree, and the change each README suggests must be found.

## Where next

- [Project initialization](project-initialization.md): set up your own project the same way.
- [Interaction scenarios](../features/interaction-scenarios.md): clicks, hovers, scrolls and page
  loads.
- [GitHub Actions](../ci/github-actions.md): run MotionPR on every pull request.
