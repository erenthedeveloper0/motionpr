import { motionprGsap } from "@erenthedeveloper0/motionpr/gsap";
import { useGSAP } from "@gsap/react";
import gsap from "gsap";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import "./styles.css";

// Connect GSAP to MotionPR once, in the entry, before React renders anything that animates.
// Outside a MotionPR capture this returns false and changes nothing.
motionprGsap.register(gsap);
gsap.registerPlugin(useGSAP);

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
