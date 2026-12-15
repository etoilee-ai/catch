import { createContext, useContext, useEffect } from "react";

import type { Api, UiHealth, UiPage } from "../api";

const responseDelay = 5_000;

/** Observe platform failures alongside React's caught and uncaught render failures. */
export function observeRendererFailures(report: () => void, target: EventTarget = window) {
  const error = (event: Event) => {
    // The browser reports deferred resize delivery without throwing a JavaScript exception.
    // WebKit supplies the document URL; real exceptions, script positions and other URLs still fail.
    if (
      event instanceof ErrorEvent &&
      event.message === "ResizeObserver loop completed with undelivered notifications." &&
      event.error == null &&
      (event.filename === "" || event.filename === document.URL) &&
      event.lineno === 0 &&
      event.colno === 0
    )
      return;
    report();
  };
  const rejection = () => report();
  target.addEventListener("error", error);
  target.addEventListener("unhandledrejection", rejection);
  return () => {
    target.removeEventListener("error", error);
    target.removeEventListener("unhandledrejection", rejection);
  };
}

function rendered(root: HTMLElement) {
  const view = root.querySelector<HTMLElement>("[data-catch-view]");
  if (
    !root.isConnected ||
    !view ||
    !view.textContent?.trim() ||
    view.matches('[role="alert"], [aria-busy="true"]') ||
    view.querySelector('[role="alert"], [aria-busy="true"]')
  )
    return false;
  const bounds = view.getBoundingClientRect();
  for (let element: HTMLElement | null = view; element; element = element.parentElement) {
    const style = getComputedStyle(element);
    if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") return false;
  }
  return (
    bounds.width > 0 &&
    bounds.height > 0 &&
    bounds.right > 0 &&
    bounds.bottom > 0 &&
    bounds.left < window.innerWidth &&
    bounds.top < window.innerHeight
  );
}

/** Observe committed views and a later renderer turn; an ErrorBoundary fallback is never healthy. */
export function createUiHealth(api: Pick<Api, "reportUiHealth">, root: HTMLElement) {
  let failed = false;
  let eligible = false;
  let synced = false;
  let ready = false;
  let responsive = false;
  let due = false;
  let firstFrame = 0;
  let secondFrame = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  // Only a render failure says where it happened; health is about the whole window.
  let page: UiPage | null = null;
  const report = (health: UiHealth) => {
    // Diagnostics must not create a new unhandled rejection when IPC itself is unavailable.
    try {
      void api.reportUiHealth(health, health === "render_failed" ? page : null).catch(() => {});
    } catch {}
  };
  const check = () => {
    firstFrame = 0;
    secondFrame = 0;
    if (failed || !eligible || !rendered(root)) return;
    if (!ready) {
      ready = true;
      report("ready");
    }
    if (synced && due && !responsive) {
      responsive = true;
      report("responsive");
      observer.disconnect();
    }
  };
  const schedule = () => {
    if (failed || responsive || firstFrame || secondFrame) return;
    firstFrame = requestAnimationFrame(() => {
      firstFrame = 0;
      secondFrame = requestAnimationFrame(check);
    });
  };
  const observer = new MutationObserver(schedule);
  observer.observe(root, { childList: true, subtree: true, attributes: true, characterData: true });
  return {
    observe(canRender: boolean, hasSynced: boolean) {
      eligible = canRender;
      synced = hasSynced;
      if (synced && timer === undefined) {
        timer = setTimeout(() => {
          due = true;
          schedule();
        }, responseDelay);
      }
      schedule();
    },
    /** The page the window shows now, which a later render failure reports. */
    showing(current: UiPage) {
      page = current;
    },
    renderFailed() {
      if (failed) return;
      failed = true;
      observer.disconnect();
      report("render_failed");
    },
    dispose() {
      failed = true;
      observer.disconnect();
      cancelAnimationFrame(firstFrame);
      cancelAnimationFrame(secondFrame);
      clearTimeout(timer);
    },
  };
}

export const UiHealthContext = createContext<ReturnType<typeof createUiHealth> | null>(null);

export function useUiHealth(ready: boolean, synced: boolean, page: UiPage) {
  const health = useContext(UiHealthContext);
  useEffect(() => health?.observe(ready, synced), [health, ready, synced]);
  // During render, not in an effect: a page that throws while it first renders is reported by
  // its error boundary before any effect of this render runs. Assigning the same page again on
  // a repeated render changes nothing.
  health?.showing(page);
}
