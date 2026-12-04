import { useGSAP } from "@gsap/react";
import gsap from "gsap";
import { useCallback, useEffect, useRef, useState } from "react";

const WORK = [
  { id: "work-1", title: "Northwind", kind: "Brand system" },
  { id: "work-2", title: "Field Day", kind: "Product launch" },
  { id: "work-3", title: "Tidewater", kind: "Website" },
  { id: "work-4", title: "Parallel", kind: "Motion guide" },
];

export function App() {
  const [cartOpen, setCartOpen] = useState(false);
  const closeCart = useCallback(() => setCartOpen(false), []);
  return (
    <>
      <header className="bar">
        <span className="logo">Lumen</span>
        <button
          className="button"
          type="button"
          data-testid="cart-open"
          aria-expanded={cartOpen}
          aria-controls="cart"
          onClick={() => setCartOpen(true)}
        >
          Cart · 2
        </button>
      </header>
      <main>
        <Hero />
        <Work />
      </main>
      <Cart open={cartOpen} onClose={closeCart} />
    </>
  );
}

/** A named GSAP timeline that plays once on load; its labels name the tweens in findings. */
function Hero() {
  const scope = useRef<HTMLElement>(null);
  useGSAP(
    () => {
      gsap
        .timeline({ id: "hero-intro", defaults: { ease: "power3.out" } })
        .addLabel("kicker")
        .from("[data-motionpr-id=hero-kicker]", { y: 16, autoAlpha: 0, duration: 0.5 })
        .addLabel("title", "-=0.25")
        .from("[data-motionpr-id=hero-title]", { y: 32, autoAlpha: 0, duration: 0.8 }, "title")
        .addLabel("cta", "-=0.45")
        .from("[data-motionpr-id=hero-cta]", { y: 12, autoAlpha: 0, duration: 0.5 }, "cta");
    },
    { scope },
  );
  return (
    <section className="hero" ref={scope}>
      <p className="kicker" data-motionpr-id="hero-kicker">
        Independent design studio
      </p>
      <h1 data-motionpr-id="hero-title">We make interfaces that move with intent.</h1>
      <a className="cta" href="#work" data-motionpr-id="hero-cta">
        See selected work
      </a>
    </section>
  );
}

/** Four cards revealed with one staggered tween when the button is pressed. */
function Work() {
  const scope = useRef<HTMLElement>(null);
  const { contextSafe } = useGSAP({ scope });
  const reveal = contextSafe(() => {
    gsap.fromTo(
      ".work-card",
      { y: 24, autoAlpha: 0 },
      { id: "work-reveal", y: 0, autoAlpha: 1, duration: 0.5, ease: "power2.out", stagger: 0.08 },
    );
  });
  return (
    <section className="work" id="work" ref={scope}>
      <div className="work-head">
        <h2>Selected work</h2>
        <button className="button" type="button" data-testid="show-work" onClick={reveal}>
          Show work
        </button>
      </div>
      <div className="work-grid">
        {WORK.map((item) => (
          <article className="work-card" key={item.id} data-testid={item.id}>
            <div className="swatch" />
            <h3>{item.title}</h3>
            <p>{item.kind}</p>
          </article>
        ))}
      </div>
    </section>
  );
}

/** A drawer that GSAP slides in and out; Escape and the close button close it. */
function Cart({ open, onClose }: { open: boolean; onClose: () => void }) {
  const drawer = useRef<HTMLElement>(null);
  const opened = useRef(false);
  // Off-screen before the first paint. GSAP owns the transform from here on: a transform set in
  // CSS would be read as a pixel offset and kept under xPercent. (gsap.set is not motion, so
  // MotionPR does not record it.)
  useGSAP(() => {
    gsap.set(drawer.current, { xPercent: 100 });
  });
  useGSAP(
    () => {
      if (!open && !opened.current) return;
      opened.current = true;
      gsap.to(
        drawer.current,
        open
          ? { id: "cart-in", xPercent: 0, duration: 0.45, ease: "power3.out" }
          : { id: "cart-out", xPercent: 100, duration: 0.3, ease: "power2.in" },
      );
    },
    { dependencies: [open] },
  );
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <aside className="cart" id="cart" ref={drawer} data-testid="cart-drawer" inert={!open}>
      <div className="cart-head">
        <h2>Your cart</h2>
        <button className="button" type="button" data-testid="cart-close" onClick={onClose}>
          Close
        </button>
      </div>
      <ul className="cart-items">
        <li>
          <span>Motion audit</span>
          <span>€1,200</span>
        </li>
        <li>
          <span>Prototype sprint</span>
          <span>€3,400</span>
        </li>
      </ul>
    </aside>
  );
}
