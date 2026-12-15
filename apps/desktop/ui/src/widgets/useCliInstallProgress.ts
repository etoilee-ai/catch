import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useEffectEvent, type RefObject } from "react";
import { useApi, type CliInstallView } from "../api";
import { chatKeys, cliInstallQuery } from "../queries/chat";

/** Coalesce native progress, then read again after an overlapping read. IPC replies cannot be
 * cancelled, so replacing or reusing a stale reply alone cannot establish the final state. */
export function useCliInstallProgress(
  agent: string,
  maintaining: RefObject<number>,
  onSettled: (plan: CliInstallView) => void,
) {
  const api = useApi();
  const client = useQueryClient();
  const settled = useEffectEvent(onSettled);
  useEffect(() => {
    const key = chatKeys.cliInstall(agent);
    const current = () => client.getQueryData<CliInstallView>(key);
    let stopped = false;
    let reading = false;
    let requested = 0;
    let completed = 0;
    let observed: { operation: string | null; external: boolean } | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stop: (() => void) | undefined;
    const observe = () => {
      const plan = current();
      if (plan?.phase && (!observed || observed.operation !== plan.operation))
        observed = { operation: plan.operation, external: maintaining.current === 0 };
    };
    const reload = async () => {
      reading = true;
      try {
        while (completed !== requested) {
          if (stopped) break;
          const revision = requested;
          const overlapping = client.isFetching({ queryKey: key, exact: true }) > 0;
          observe();
          await client.invalidateQueries({ queryKey: key, exact: true }, { cancelRefetch: false });
          observe();
          if (overlapping && !stopped)
            await client.fetchQuery({ ...cliInstallQuery(api, agent), staleTime: 0 });
          completed = revision;
        }
        const latest = current();
        if (!stopped && observed && latest && !latest.phase) {
          const external = observed.external;
          observed = null;
          if (external) settled(latest);
        }
      } catch {
        // The query presents the failed read and its retry; no background exception is lost.
      } finally {
        reading = false;
      }
    };
    void api
      .onChatChanged(() => {
        const plan = current();
        if (maintaining.current === 0 && plan && !plan.phase) return;
        requested++;
        if (reading || timer !== undefined) return;
        timer = setTimeout(() => {
          timer = undefined;
          void reload();
        }, 40);
      })
      .then((unsubscribe) => {
        if (stopped) unsubscribe();
        else stop = unsubscribe;
      });
    return () => {
      stopped = true;
      clearTimeout(timer);
      stop?.();
    };
  }, [agent, api, client, maintaining]);
}
