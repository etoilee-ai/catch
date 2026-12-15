import { useQuery } from "@tanstack/react-query";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { useApi, type CliUpdateResult } from "../../../api";
import { cliUpdateQuery } from "../../../queries/chat";
import { usePendingAction } from "../../../shared/pending";
import { useCliExitGuard } from "../../../widgets/useCliExitGuard";

type State =
  | { kind: "idle" }
  | { kind: "updating" }
  | { kind: "checking" }
  | { kind: "failed"; result: CliUpdateResult }
  | { kind: "error"; error: unknown };

export function useCliUpdate(agent: string, onReady: () => Promise<void>) {
  const api = useApi();
  const plan = useQuery(cliUpdateQuery(api, agent));
  const [state, setState] = useState<State>({ kind: "idle" });
  const [manual, setManual] = useState(false);
  const mounted = useRef(true);
  const { blockedError, unconfirmed, recordFailure } = useCliExitGuard([
    plan.error,
    state.kind === "error" ? state.error : undefined,
  ]);
  const blocked = blockedError !== undefined;
  const check = usePendingAction(async () => {
    if (blocked || unconfirmed.current) return;
    setState({ kind: "checking" });
    try {
      const latest = await plan.refetch({ throwOnError: true });
      if (unconfirmed.current) return;
      if (mounted.current && !latest.data?.blocked) await onReady();
      if (mounted.current) setState({ kind: "idle" });
    } catch (error) {
      if (mounted.current) setState({ kind: "error", error: recordFailure(error) });
    }
  });
  const update = usePendingAction(async () => {
    if (blocked || unconfirmed.current || plan.data?.blocked) return;
    const planId = plan.data?.plan_id;
    if (!planId) return;
    setState({ kind: "updating" });
    try {
      const result = await api.chatUpdateCli(agent, planId);
      if (!mounted.current || unconfirmed.current) return;
      if (result.failure) {
        setState({ kind: "failed", result });
        await plan.refetch();
        return;
      }
      setState({ kind: "checking" });
      await onReady();
      if (mounted.current) setState({ kind: "idle" });
    } catch (error) {
      if (mounted.current) {
        setState({ kind: "error", error: recordFailure(error) });
      }
    }
  });
  const busy = check.pending || update.pending;
  const onFocus = useEffectEvent(() => {
    if (!blocked && !busy) check.start();
  });
  useEffect(() => {
    mounted.current = true;
    let stop: (() => void) | undefined;
    void api.onWindowFocused(onFocus).then((unsubscribe) => {
      if (mounted.current) stop = unsubscribe;
      else unsubscribe();
    });
    return () => {
      mounted.current = false;
      stop?.();
    };
  }, [api]);
  return {
    plan,
    state,
    manual,
    toggleManual: () => setManual((shown) => !shown),
    check,
    update,
    busy,
    blocked,
    blockedError,
  };
}
