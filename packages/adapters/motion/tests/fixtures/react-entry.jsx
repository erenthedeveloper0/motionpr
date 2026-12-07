// Bundled with React and Motion (development build) for the Motion adapter's integration tests.
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { motion } from "motion/react";

const candidate = new URLSearchParams(location.search).get("variant") === "candidate";
window.calls = { update: 0, complete: 0, layoutComplete: 0 };

function App() {
  const [open, setOpen] = useState(false);
  return (
    <div>
      <button data-testid="toggle" onClick={() => setOpen((o) => !o)}>
        toggle
      </button>
      <motion.div
        data-testid="card"
        style={{ height: 40, background: "rgb(255, 0, 0)", margin: "8px 0" }}
        initial={false}
        animate={{ width: open ? 200 : 80, backgroundColor: open ? "#0000ff" : "#ff0000" }}
        transition={{ type: "spring", stiffness: 200, damping: candidate ? 10 : 20 }}
        onUpdate={() => window.calls.update++}
        onAnimationComplete={() => window.calls.complete++}
      />
      <motion.div
        data-testid="panel"
        layout
        transition={{ type: "spring", bounce: candidate ? 0.45 : 0.2, visualDuration: 0.4 }}
        onLayoutAnimationComplete={() => window.calls.layoutComplete++}
        style={{
          height: 30,
          width: open ? 300 : 100,
          marginLeft: open ? 100 : 0,
          background: "rgb(0, 128, 0)",
        }}
      />
    </div>
  );
}

createRoot(document.getElementById("root")).render(<App />);
