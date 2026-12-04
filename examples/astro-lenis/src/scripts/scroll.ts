import { motionprLenis } from "@erenthedeveloper0/motionpr/lenis";
import Lenis from "lenis";
import "lenis/dist/lenis.css";

// Smooth scrolling for the whole page. `anchors: true` makes in-page links scroll with Lenis
// too. Change `lerp` (how far each frame closes the gap) and run `npx motionpr run`: MotionPR
// reports the new settle time and peak velocity.
const lenis = new Lenis({ autoRaf: true, anchors: true, lerp: 0.1 });

// Outside a MotionPR capture this does nothing.
motionprLenis.attach(lenis, { name: "page" });

// Sections fade up the first time they enter the viewport (CSS transitions in global.css).
const observer = new IntersectionObserver(
  (entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      entry.target.classList.add("is-visible");
      observer.unobserve(entry.target);
    }
  },
  { threshold: 0.2 },
);
for (const element of document.querySelectorAll(".reveal")) observer.observe(element);
