import { useLayoutEffect, useRef } from "react";

/** A placeholder holds still at least this long, so a quick read never flickers. */
export const PULSE_STILL_MS = 1000;
/** One breath; `skeleton-pulse` in states.css lasts as long. */
export const PULSE_CYCLE_MS = 2000;

/** How long a placeholder shown now waits: it holds still, then starts on the page's next beat. */
export function pulseDelay(now: number): number {
  const earliest = now + PULSE_STILL_MS;
  return PULSE_STILL_MS + ((PULSE_CYCLE_MS - (earliest % PULSE_CYCLE_MS)) % PULSE_CYCLE_MS);
}

/**
 * When a placeholder starts to breathe: after it has held still, at the next beat of one clock the
 * whole page shares, so placeholders that appear at different times breathe together. Set, as
 * `--skeleton-pulse-delay`, on the element the ref is given, a placeholder or the element around
 * several, each time it is shown: a page kept hidden and shown again restarts its animation.
 */
export function usePulseDelay<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  useLayoutEffect(() => {
    const now = (document.timeline?.currentTime as number | null) ?? performance.now();
    ref.current?.style.setProperty("--skeleton-pulse-delay", `${Math.round(pulseDelay(now))}ms`);
  }, []);
  return ref;
}
