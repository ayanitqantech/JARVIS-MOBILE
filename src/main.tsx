import { createRoot } from "react-dom/client";
import App from "./App.tsx";
import { ErrorBoundary } from "./components/ErrorBoundary.tsx";
import "./index.css";

function installViewportHeightSync(): void {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return;
  }

  let lastAppHeight = -1;
  let lastKeyboardInset = -1;

  const sync = () => {
    const vv = window.visualViewport;
    const rawHeight = vv ? vv.height : window.innerHeight;
    const appHeight = Math.max(0, Math.round(rawHeight));
    const keyboardInset = vv
      ? Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop))
      : 0;

    const rootStyle = document.documentElement.style;
    if (appHeight > 0 && appHeight !== lastAppHeight) {
      lastAppHeight = appHeight;
      rootStyle.setProperty("--jarvis-app-height", `${appHeight}px`);
    }
    if (keyboardInset !== lastKeyboardInset) {
      lastKeyboardInset = keyboardInset;
      rootStyle.setProperty("--jarvis-keyboard-inset", `${keyboardInset}px`);
    }
  };

  sync();
  window.addEventListener("resize", sync, { passive: true });
  window.addEventListener("orientationchange", sync, { passive: true });
  window.visualViewport?.addEventListener("resize", sync, { passive: true });
}

installViewportHeightSync();

createRoot(document.getElementById("root")!).render(
  <ErrorBoundary>
    <App />
  </ErrorBoundary>
);
