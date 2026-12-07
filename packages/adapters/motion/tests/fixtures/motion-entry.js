// Bundled with Motion (production build) for the Motion adapter's integration tests.
import { animate, stagger } from "motion";

const candidate = new URLSearchParams(location.search).get("variant") === "candidate";
const $ = (id) => document.querySelector(`[data-testid=${id}]`);
window.calls = { update: 0, complete: 0 };
const count = {
  onUpdate: () => window.calls.update++,
  onComplete: () => window.calls.complete++,
};
window.Motion = { animate, stagger };

const on = (id, run) => $(id).addEventListener("click", run);
// width is not composited: Motion runs it on its own frame loop.
on("spring-js", () =>
  animate(
    $("width-box"),
    { width: [80, 240] },
    { type: "spring", stiffness: 300, damping: candidate ? 8 : 15, ...count },
  ),
);
// x composes into one Web Animation per element, with the spring traced into linear().
on("spring-waapi", () =>
  animate(
    $("slide-box"),
    { x: [0, 200] },
    { type: "spring", bounce: candidate ? 0.5 : 0.25, visualDuration: 0.4 },
  ),
);
on("tween", () =>
  animate(
    $("tween-box"),
    { height: [40, 80] },
    { duration: candidate ? 0.6 : 0.4, ease: candidate ? "easeIn" : "easeOut", ...count },
  ),
);
on("stagger", () =>
  animate(
    ".item",
    { width: [40, 80] },
    { delay: stagger(candidate ? 0.12 : 0.08), type: "spring", stiffness: 400, damping: 30 },
  ),
);
on("loop", () =>
  animate(
    $("loop-box"),
    { width: [40, 120] },
    { duration: 0.6, repeat: Infinity, repeatType: "reverse", ease: "linear" },
  ),
);
on("value", () => animate(0, 100, { duration: 0.3, onUpdate: count.onUpdate }));
on("velocity", () =>
  animate(
    $("velocity-box"),
    { width: [80, 200] },
    { type: "spring", stiffness: 200, damping: 20, velocity: candidate ? 0 : 1200 },
  ),
);
