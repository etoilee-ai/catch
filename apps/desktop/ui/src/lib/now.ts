import { useEffect, useState } from "react";
import { localDay } from "./dateTime";

const NO_TIMES: readonly (number | null)[] = [];

/** Refresh at elapsed-time boundaries and local midnight, and catch up after suspension. */
export function useNow(times: readonly (number | null)[] = NO_TIMES): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const refresh = () => {
      const current = new Date();
      setNow(current);
      clearTimeout(timer);
      timer = setTimeout(refresh, nextActivityRefresh(times, current));
    };
    refresh();
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [times]);
  return now;
}

function nextActivityRefresh(times: readonly (number | null)[], now: Date): number {
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).getTime();
  let delay = Math.min(60_000, midnight - now.getTime());
  for (const at of times) {
    if (at === null || !Number.isFinite(at) || localDay(at) !== now.toDateString()) continue;
    const elapsed = now.getTime() - at;
    if (elapsed < 0) delay = Math.min(delay, -elapsed);
    else {
      const unit = elapsed < 3_600_000 ? 60_000 : 3_600_000;
      delay = Math.min(delay, unit - (elapsed % unit));
    }
  }
  return delay;
}
