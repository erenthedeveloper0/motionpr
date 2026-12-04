# MotionPR examples

Three small sites set up the way a project uses MotionPR: a config with scenarios, a web server
MotionPR starts on its own, a baseline committed next to the code, and a CI job that compares
every pull request against it. Each one is a standalone npm project; copy one out of the repository
and it runs as it is.

| Example                     | Stack                                 | What MotionPR checks                                                                                       |
| --------------------------- | ------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| [plain-html](plain-html/)   | One HTML page, no build step          | CSS transitions (a menu panel, a hover), CSS animations with a stagger, Web Animations (a checklist)       |
| [react-gsap](react-gsap/)   | React 19, GSAP 3 with `useGSAP`, Vite | A named GSAP timeline with labels, a staggered reveal, a drawer that slides in and out (GSAP adapter)      |
| [astro-lenis](astro-lenis/) | Astro 7, Lenis                        | Smooth scrolling from an anchor link and from the mouse wheel, scroll-revealed transitions (Lenis adapter) |

## Run one

```bash
git clone https://github.com/erenthedeveloper0/motionpr.git
cp -r motionpr/examples/react-gsap my-motion-example
cd my-motion-example
npm install
npx motionpr install
```

Each README then walks through the same three steps: approve a baseline from your machine, make
the change it suggests, and run `npx motionpr run` to see MotionPR report it.

## Baselines and CI

The baselines committed in `.motionpr/baseline/` were captured by
[the Examples workflow](../.github/workflows/examples.yml) on Linux, where CI compares. Animation
timing is the same on every platform, but text renders differently on macOS, Windows and Linux,
so on your machine approve a baseline of your own before you compare (each README shows how).

In this repository the examples run the MotionPR built from the same commit, so a change to
MotionPR that alters what an example records fails that workflow. In your own project,
`npx motionpr init --github` writes the equivalent workflow.

Maintainers: see [CONTRIBUTING.md](../CONTRIBUTING.md#example-projects) for refreshing the
baselines.
