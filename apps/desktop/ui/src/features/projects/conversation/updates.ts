import { useEffect, useRef } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useApi, type Api, type ChatDelta, type ChatSnapshot } from "../../../api";
import { chatHistoryQuery, chatKeys } from "../../../queries/chat";

type Frame = { cursor: number; snapshot: ChatSnapshot };

export function useChatHistory(
  agent: string,
  sessionId: string,
  branchId: string | undefined,
  enabled: boolean,
) {
  const api = useApi();
  return useQuery({
    ...chatHistoryQuery(api, agent, sessionId, branchId),
    enabled: enabled && sessionId !== "",
  });
}

export function applyChanges(previous: ChatSnapshot | undefined, delta: ChatDelta): ChatSnapshot {
  if (delta.reset) return delta.snapshot;
  const entries = [...(previous?.entries ?? [])];
  for (const change of delta.changes) {
    if (change.kind === "replace") entries[change.index] = change.entry;
    else {
      const before = entries[change.index];
      if (!before) throw new Error("Conversation update is missing its initial entry.");
      entries[change.index] = {
        ...before,
        text: before.text + change.text,
        ...(change.reply_stage ? { reply_stage: change.reply_stage } : {}),
      };
    }
  }
  return { ...delta.snapshot, entries };
}

export function useChatSnapshot(runtimeId: string | undefined) {
  const api = useApi();
  const client = useQueryClient();
  const key = chatKeys.snapshot(runtimeId);
  return useQuery({
    queryKey: key,
    enabled: runtimeId !== undefined,
    queryFn: async (): Promise<Frame> => {
      const previous = client.getQueryData<Frame>(key);
      const delta = await api.chatChanges(runtimeId!, previous?.cursor ?? null);
      return { cursor: delta.cursor, snapshot: applyChanges(previous?.snapshot, delta) };
    },
  });
}

/**
 * Reloads what the conversation panes show whenever a connection changes. Changes come in bursts
 * while an agent streams, so they are gathered for a moment before reloading.
 */
export function useChatUpdates() {
  const api = useApi();
  const client = useQueryClient();
  useEffect(() => {
    let cancelled = false;
    let stop: (() => void) | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    void api
      .onChatChanged(() => {
        if (timer !== undefined) return;
        timer = setTimeout(() => {
          timer = undefined;
          void client.invalidateQueries({ queryKey: chatKeys.all });
        }, 40);
      })
      .then((unsubscribe) => {
        if (cancelled) unsubscribe();
        else stop = unsubscribe;
      })
      .catch(() => void client.invalidateQueries({ queryKey: chatKeys.all }));
    return () => {
      cancelled = true;
      stop?.();
      clearTimeout(timer);
    };
  }, [api, client]);
}

/**
 * A failure with a source session stays in the pending list. An unnamed connection has no
 * conversation to reopen, so retire it when the pane leaves if it fails.
 */
export function useCloseFailedOnLeave(view: ChatSnapshot | undefined) {
  const api = useApi();
  const latest = useRef(view);
  useEffect(() => {
    latest.current = view;
  });
  useEffect(
    () => () => {
      const last = latest.current;
      if (last?.session_id) return;
      if (last?.phase === "failed") void api.chatClose(last.runtime_id);
      if (last?.phase === "connecting") closeIfItFails(api, last.runtime_id);
    },
    [api],
  );
}

/** Follows a connection until it stops connecting, and closes it if it failed. */
function closeIfItFails(api: Api, runtimeId: string) {
  let done = false;
  let stop: (() => void) | undefined;
  const finish = () => {
    done = true;
    stop?.();
  };
  const check = async () => {
    if (done) return;
    const runtime = (await api.chatList()).find((each) => each.runtime_id === runtimeId);
    if (done || runtime?.phase === "connecting") return;
    finish();
    if (runtime?.phase === "failed") await api.chatClose(runtimeId);
  };
  // A read that fails leaves nothing to go on; the connection stays as it is.
  const follow = () => void check().catch(finish);
  void api
    .onChatChanged(follow)
    .then((unsubscribe) => {
      stop = unsubscribe;
      if (done) unsubscribe();
      else follow();
    })
    .catch(finish);
}
