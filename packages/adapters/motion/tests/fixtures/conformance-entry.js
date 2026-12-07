// Motion that starts on load, as the conformance suite expects: a spring on Motion's frame loop,
// a stagger, an endless loop and a spring Motion hands to the Web Animations API. Callbacks
// report to the suite's hook.
import { animate, stagger } from "motion";
import { version } from "motion/package.json";

window.MotionprMotion.createMotionInstrumentation({ version });

const hook = () => window.__MOTIONPR_CHECK__?.callback();
const $ = (s) => document.querySelector(`[data-testid=${s}]`);
animate(
  $("box"),
  { width: [50, 200] },
  { type: "spring", stiffness: 300, damping: 20, onUpdate: hook, onComplete: hook },
);
animate(".item", { height: [50, 80] }, { duration: 0.4, delay: stagger(0.08), ease: "easeOut" });
animate(
  $("loop"),
  { width: [50, 120] },
  { duration: 1, repeat: Infinity, ease: "linear", onRepeat: hook },
);
animate($("slide"), { x: [0, 120] }, { type: "spring", bounce: 0.3, visualDuration: 0.5 });
