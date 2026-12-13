import ReactDOM from "react-dom/client";
import App from "./App";
import "./styles.css";

// Apply saved theme immediately so the splash screen matches light/dark mode before React mounts.
try {
  const savedTheme =
    localStorage.getItem("agent-tarmac.theme") ??
    localStorage.getItem("agency-shell.theme");
  const initialTheme =
    savedTheme === "dark" || savedTheme === "light"
      ? savedTheme
      : window.matchMedia("(prefers-color-scheme: dark)").matches
        ? "dark"
        : "light";
  document.documentElement.dataset.theme = initialTheme;
} catch {}

const bootStartedAt = performance.now();
let preflightTimer: number | null = null;
let statusTimer: number | null = null;
let leaveTimer: number | null = null;
let leaving = false;

function dismissSplash(immediate = false) {
  const splash = document.getElementById("tarmac-splash");
  if (!splash || leaving) return;
  const status = document.getElementById("tarmac-splash-status");
  const reducedMotion = window.matchMedia(
    "(prefers-reduced-motion: reduce)",
  ).matches;

  if (immediate || reducedMotion) {
    leaving = true;
    if (preflightTimer !== null) window.clearTimeout(preflightTimer);
    if (statusTimer !== null) window.clearTimeout(statusTimer);
    if (leaveTimer !== null) window.clearTimeout(leaveTimer);
    if (status) status.textContent = "v0.1.0 · Ready";
    splash.classList.add("is-leaving");
    window.setTimeout(() => splash.remove(), reducedMotion ? 130 : 300);
    return;
  }

  if (leaveTimer !== null) return;
  const elapsed = performance.now() - bootStartedAt;
  const remaining = Math.max(0, 4000 - elapsed);

  if (status) {
    preflightTimer = window.setTimeout(
      () => {
        if (!leaving) status.textContent = "v0.1.0 · Loading workspace…";
      },
      Math.max(0, remaining - 2200),
    );
    statusTimer = window.setTimeout(
      () => {
        if (!leaving) status.textContent = "v0.1.0 · Ready";
      },
      Math.max(0, remaining - 900),
    );
  }

  leaveTimer = window.setTimeout(() => {
    leaving = true;
    splash.classList.add("is-leaving");
    window.setTimeout(() => splash.remove(), 300);
  }, remaining);
}

document
  .getElementById("tarmac-splash")
  ?.addEventListener("click", () => dismissSplash(true));

void Promise.all([
  document.fonts.load('400 14px "Mona Sans"'),
  document.fonts.load('400 16px "Cascadia Mono"'),
])
  .catch(() => {})
  .then(() => {
    ReactDOM.createRoot(document.getElementById("root")!).render(<App />);
    requestAnimationFrame(() => dismissSplash(false));
  });
