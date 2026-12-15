import { useEffect, useState } from "react";

export const SKELETON_DELAY_MS = 300;

/** Reserve the loading region immediately, but hide its shape during a quick read. */
export function useSkeletonDelay(delayed = true): boolean {
  const [shown, setShown] = useState(!delayed);
  useEffect(() => {
    if (!delayed) return;
    const timer = setTimeout(() => setShown(true), SKELETON_DELAY_MS);
    return () => clearTimeout(timer);
  }, [delayed]);
  return !delayed || shown;
}
