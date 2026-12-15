import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { useApi, type Api, type ChatSnapshot, type ChatSteerOutcome } from "../../../api";
import { chatKeys } from "../../../queries/chat";
import { useChatRuntimes } from "../../../widgets/chatRuntimes";
import { useChatUpdates } from "./updates";

const key = chatKeys.followups;
const empty: Followup[] = [];
let nextId = 0;

/**
 * Why a follow-up is held: the agent's answer, or the call's own failure, which is worded when shown
 * so it follows the UI language.
 */
export type DeliveryFailure =
  | Exclude<ChatSteerOutcome, { kind: "injected" }>
  | { kind: "unconfirmed"; cause: unknown };

export interface Followup {
  id: string;
  runtime: string;
  agent: string;
  session: string;
  afterTurn: number;
  text: string;
  edit: string | null;
  delivery: "queue" | "steer";
  state: "queued" | "sending" | "held";
  error?: DeliveryFailure;
}

export function useFollowups() {
  return useQuery({
    queryKey: key,
    queryFn: () => empty,
    initialData: empty,
    enabled: false,
    gcTime: Infinity,
  }).data;
}

export function enqueueFollowup(client: QueryClient, chat: ChatSnapshot, text: string) {
  return addFollowup(client, chat, text, "queue") !== undefined;
}

export function sendSteer(client: QueryClient, api: Api, chat: ChatSnapshot, text: string) {
  const current = client.getQueryData<Followup[]>(key) ?? empty;
  if (
    !chat.can_steer ||
    current.some(
      (item) => item.runtime === chat.runtime_id && item.delivery === "steer" && item.state === "sending",
    )
  )
    return false;
  const item = addFollowup(client, chat, text, "steer");
  if (!item) return false;
  trackDelivery(client, item, api.chatSteer(chat.runtime_id, chat.turn, text));
  return true;
}

function addFollowup(client: QueryClient, chat: ChatSnapshot, text: string, delivery: Followup["delivery"]) {
  if (chat.phase !== "running" || !chat.session_id || !text.trim()) return;
  const item: Followup = {
    id: String(++nextId),
    runtime: chat.runtime_id,
    agent: chat.agent,
    session: chat.session_id,
    afterTurn: chat.turn,
    text,
    edit: null,
    delivery,
    state: delivery === "queue" ? "queued" : "sending",
  };
  client.setQueryData<Followup[]>(key, (items = empty) => [...items, item]);
  return item;
}

export function updateFollowup(client: QueryClient, id: string, update: (item: Followup) => Followup | null) {
  client.setQueryData<Followup[]>(key, (items = empty) =>
    items.flatMap((item) => (item.id === id && item.state !== "sending" ? (update(item) ?? []) : [item])),
  );
}

export function holdFollowups(client: QueryClient, runtime: string) {
  client.setQueryData<Followup[]>(key, (items = empty) => hold(items, runtime));
}

function hold(items: Followup[], runtime: string) {
  return items.map((item) =>
    item.runtime === runtime && item.state === "queued" ? { ...item, state: "held" as const } : item,
  );
}

function trackDelivery(client: QueryClient, item: Followup, sent: Promise<void | ChatSteerOutcome>) {
  const retain = (error: DeliveryFailure) =>
    client.setQueryData<Followup[]>(key, (current = empty) =>
      (item.delivery === "queue" ? hold(current, item.runtime) : current).map((each) =>
        each.id === item.id ? { ...each, state: "held", error } : each,
      ),
    );
  void sent
    .then(
      (outcome) => {
        if (outcome && outcome.kind !== "injected") return retain(outcome);
        return client.setQueryData<Followup[]>(key, (current = empty) =>
          current.filter((each) => each.id !== item.id),
        );
      },
      (cause: unknown) => retain({ kind: "unconfirmed", cause }),
    )
    .finally(() => void client.invalidateQueries({ queryKey: chatKeys.all }));
}

export function useFollowupDispatch() {
  const client = useQueryClient();
  const api = useApi();
  useChatUpdates();
  const { data: runtimes } = useChatRuntimes();
  const items = useFollowups();
  useEffect(() => {
    if (!runtimes) return;
    const seen = new Set<string>();
    for (const item of items) {
      if (item.delivery === "steer" || item.state === "held" || seen.has(item.runtime)) continue;
      seen.add(item.runtime);
      if (item.state !== "queued") continue;
      const chat = runtimes.find((runtime) => runtime.runtime_id === item.runtime);
      if (
        !chat ||
        chat.phase === "closed" ||
        chat.phase === "failed" ||
        chat.phase === "cancelling" ||
        (chat.phase === "ready" && chat.turn >= item.afterTurn && chat.stop_reason !== "EndTurn")
      ) {
        holdFollowups(client, item.runtime);
        continue;
      }
      if (item.edit !== null || chat.phase !== "ready" || chat.turn < item.afterTurn) continue;
      // Claim the head before sending. The next item waits for its own turn to end even while
      // the ready snapshot from this turn remains cached.
      let claimed = false;
      client.setQueryData<Followup[]>(key, (current = empty) => {
        if (
          current.find(
            (each) => each.runtime === item.runtime && each.delivery === "queue" && each.state !== "held",
          ) !== item
        )
          return current;
        claimed = true;
        return current.map((each) => {
          if (each.id === item.id) return { ...each, state: "sending" };
          return each.runtime === item.runtime
            ? { ...each, afterTurn: Math.max(each.afterTurn, chat.turn + 1) }
            : each;
        });
      });
      if (!claimed) continue;
      trackDelivery(client, item, api.chatPrompt(item.runtime, item.text));
    }
  }, [api, client, items, runtimes]);
}
