import { useEffect, useRef, useState } from "react";
import { isExitUnconfirmed } from "../api";

/** A confirmed cleanup failure remains terminal for this mounted recovery flow. */
export function useCliExitGuard(errors: unknown[]) {
  const [remembered, setRemembered] = useState<unknown>(undefined);
  const unconfirmed = useRef<unknown>(undefined);
  const observed = errors.find(isExitUnconfirmed);
  if (remembered === undefined && observed !== undefined) setRemembered(observed);
  const blockedError = remembered ?? observed;
  useEffect(() => {
    if (blockedError !== undefined) unconfirmed.current = blockedError;
  }, [blockedError]);
  const recordFailure = (failure: unknown) => {
    if (isExitUnconfirmed(failure)) {
      unconfirmed.current = failure;
      setRemembered(failure);
    }
    return unconfirmed.current ?? failure;
  };
  return { blockedError, unconfirmed, recordFailure };
}
