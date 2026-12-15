import { useSyncExternalStore } from "react";

// Virtualized messages share one clock, including when search and the transcript are both open.
const listeners = new Set<() => void>();
let current = new Date();
let day = current.toDateString();
let zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
let timer: ReturnType<typeof setTimeout> | undefined;

function refresh() {
  const now = new Date();
  const nextDay = now.toDateString();
  const nextZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  if (nextDay !== day || nextZone !== zone) {
    current = now;
    day = nextDay;
    zone = nextZone;
    for (const listener of listeners) listener();
  }
  clearTimeout(timer);
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  // Recheck clock/zone changes while awake, without rerendering rows every minute.
  timer = setTimeout(refresh, Math.min(60_000, midnight.getTime() - now.getTime()));
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (listeners.size === 1) {
    refresh();
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      clearTimeout(timer);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    }
  };
}

export function useCalendarDay(): Date {
  return useSyncExternalStore(subscribe, () => current);
}
