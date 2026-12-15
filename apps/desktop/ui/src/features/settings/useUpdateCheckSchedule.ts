import { useEffect, useEffectEvent } from "react";

import { useApi } from "../../api";

/** Each trigger shares the caller's wall-clock deadline and in-flight guard. */
export function useUpdateCheckSchedule(enabled: boolean, check: () => void) {
  const { onWindowFocused } = useApi();
  const checkInBackground = useEffectEvent(check);
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    let stopFocus: (() => void) | undefined;
    const checkNow = () => checkInBackground();
    const visible = () => {
      if (document.visibilityState === "visible") checkNow();
    };
    const startup = window.setTimeout(checkNow, 0);
    // A short local tick observes elapsed wall time after sleep even when focus never changes.
    // Only an overdue caller makes a network request; this is not the request interval.
    const interval = window.setInterval(checkNow, 60_000);
    window.addEventListener("online", checkNow);
    document.addEventListener("visibilitychange", visible);
    void onWindowFocused(checkNow).then((stop) => {
      if (cancelled) stop();
      else stopFocus = stop;
    });
    return () => {
      cancelled = true;
      window.clearTimeout(startup);
      window.clearInterval(interval);
      window.removeEventListener("online", checkNow);
      document.removeEventListener("visibilitychange", visible);
      stopFocus?.();
    };
  }, [enabled, onWindowFocused]);
}
