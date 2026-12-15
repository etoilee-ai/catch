import {
  keepPreviousData,
  useMutation,
  useMutationState,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useEffect, type RefObject } from "react";

import { useApi, type AttentionItem, type ChatSnapshot } from "../api";
import { attentionQuery, chatKeys } from "../queries/chat";
import { useChatRuntimes } from "./chatRuntimes";

/** The states that end when the user has seen them (ADR-0007); waiting and running are live. */
export const ENDED: ReadonlySet<AttentionItem["state"]["kind"]> = new Set([
  "failed",
  "interrupted",
  "finished",
]);

/**
 * What of the open connections decides 要处理: which run and which wait for the user. A message
 * streaming in changes none of it, so 要处理 is read again only when a turn starts, ends or asks.
 */
function liveKey(runtimes: ChatSnapshot[] | undefined): string {
  return (runtimes ?? [])
    .map((chat) => [chat.runtime_id, chat.phase, ...chat.requests.map((request) => request.id)].join(":"))
    .sort()
    .join("|");
}

/** 要处理: the conversations Catch ran that need the user, most urgent first. */
export function useAttention() {
  const api = useApi();
  const live = liveKey(useChatRuntimes().data);
  return useQuery({ ...attentionQuery(api, live), placeholderData: keepPreviousData });
}

/**
 * Having a conversation open is seeing how its turn ended: once 要处理 lists it as ended, also when
 * it ends while open, it is marked viewed. Only then, so opening any other conversation writes
 * nothing.
 */
export function useViewedWhileOpen(
  open: { agent: string; sessionId: string } | null,
  transcript: RefObject<HTMLElement | null>,
) {
  const api = useApi();
  const attention = useAttention().data;
  const agent = open?.agent;
  const sessionId = open?.sessionId;
  const ended = attention?.some(
    (item) => item.agent === agent && item.session_id === sessionId && ENDED.has(item.state.kind),
  );
  useEffect(() => {
    const element = transcript.current;
    if (!ended || agent === undefined || sessionId === undefined || element === null) return;
    let marked = false;
    const mark = () => {
      if (marked || (typeof ResizeObserver !== "undefined" && element.getClientRects().length === 0)) return;
      marked = true;
      // A write that fails leaves the conversation in 要处理, where the user can still ignore it.
      void api.viewChat(agent, sessionId).catch(() => {});
    };
    mark();
    if (marked || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(mark);
    observer.observe(element);
    return () => observer.disconnect();
  }, [api, agent, sessionId, ended, transcript]);
}

const IGNORE = ["ignore-chat"];

/** What tells conversations in 要处理 apart, across lists read anew. */
export function attentionKey(item: Pick<AttentionItem, "agent" | "session_id">): string {
  return `${item.agent}/${item.session_id}`;
}

/**
 * Ignoring a conversation in 要处理, wherever it is listed. A button stays off while its own write
 * runs: pending ignores are read by conversation from the shared mutation cache, so a list read anew
 * into new objects, a second ignore or another page's list keeps it off until that write is done.
 */
export function useIgnoreChat(items: readonly AttentionItem[]) {
  const api = useApi();
  const client = useQueryClient();
  const ignore = useMutation({
    mutationKey: IGNORE,
    mutationFn: (item: AttentionItem) => api.ignoreChat(item.agent, item.session_id),
    // Stays pending until the list read again leaves the conversation out.
    onSuccess: () => client.invalidateQueries({ queryKey: chatKeys.attention }),
  });
  const pending = new Set(
    useMutationState({
      filters: { mutationKey: IGNORE, status: "pending" },
      select: (mutation) => attentionKey(mutation.state.variables as AttentionItem),
    }),
  );
  const failed = ignore.isError ? ignore.variables : undefined;
  const failedItem =
    failed &&
    items.find(
      (item) =>
        attentionKey(item) === attentionKey(failed) && item.at === failed.at && ENDED.has(item.state.kind),
    );
  return {
    ignore: (item: AttentionItem) => ignore.mutate(item),
    ignoring: (item: AttentionItem) => pending.has(attentionKey(item)),
    failure: failedItem === undefined ? null : { item: failedItem, error: ignore.error },
  };
}
