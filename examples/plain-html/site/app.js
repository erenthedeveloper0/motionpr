// Orbit's behaviour: a menu panel (CSS transitions, toggled by a class) and a checklist whose
// rows enter with the Web Animations API. No framework, no build step.

const toggle = document.querySelector("[data-testid=menu-toggle]");
const panel = document.querySelector("[data-testid=menu-panel]");
const backdrop = document.querySelector("[data-testid=menu-backdrop]");

function setMenu(open) {
  document.body.classList.toggle("menu-open", open);
  toggle.setAttribute("aria-expanded", String(open));
  panel.inert = !open;
}

toggle.addEventListener("click", () => setMenu(!document.body.classList.contains("menu-open")));
backdrop.addEventListener("click", () => setMenu(false));
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") setMenu(false);
});

const showTasks = document.querySelector("[data-testid=show-tasks]");
const list = document.querySelector("[data-testid=task-list]");

// Each row slides up 60 ms after the previous one.
const TASK_STAGGER_MS = 60;

showTasks.addEventListener("click", () => {
  list.hidden = false;
  showTasks.setAttribute("aria-expanded", "true");
  showTasks.disabled = true;
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  [...list.children].forEach((row, index) => {
    row.animate(
      [
        { opacity: 0, transform: "translateY(10px)" },
        { opacity: 1, transform: "none" },
      ],
      {
        id: "task-in",
        duration: 280,
        delay: index * TASK_STAGGER_MS,
        easing: "cubic-bezier(0.2, 0, 0, 1)",
        fill: "backwards",
      },
    );
  });
});
