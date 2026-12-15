import { useEffect, useRef, useState } from "react";

/** A wait shorter than this shows no spinner; the action only takes no second press meanwhile. */
export const PENDING_DELAY_MS = 300;
/** Once a spinner shows, it stays at least this long, so it does not flash. */
export const PENDING_MIN_MS = 400;

/**
 * Whether a wait has gone on long enough to show: true from `PENDING_DELAY_MS` after `active`
 * turns on, and for at least `PENDING_MIN_MS` once it is.
 */
export function useShownWait(active: boolean): boolean {
  const [shown, setShown] = useState(false);
  const since = useRef(0);
  useEffect(() => {
    if (active === shown) return;
    const wait = active ? PENDING_DELAY_MS : Math.max(0, PENDING_MIN_MS - (Date.now() - since.current));
    const timer = setTimeout(() => {
      if (active) since.current = Date.now();
      setShown(active);
    }, wait);
    return () => clearTimeout(timer);
  }, [active, shown]);
  return shown;
}

/**
 * An action a control starts, guarded from the press itself: a second press while it runs does
 * nothing, even before React renders the first. The action starts within the press, as a clipboard
 * write needs, and reports its own failure. `pending` says it runs; `shown` whether its wait has gone
 * on long enough for a spinner (`useShownWait`).
 */
export function usePendingAction(action: () => Promise<unknown>) {
  const [pending, setPending] = useState(false);
  const running = useRef(false);
  const start = () => {
    if (running.current) return;
    running.current = true;
    setPending(true);
    const settle = () => {
      running.current = false;
      setPending(false);
    };
    try {
      void action().finally(settle);
    } catch (error) {
      settle();
      throw error;
    }
  };
  return { pending, shown: useShownWait(pending), start };
}
