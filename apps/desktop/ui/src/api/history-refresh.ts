import type {
  ChatHistory_Serialize as ChatHistory,
  ChatHistoryResponse_Serialize as ChatHistoryResponse,
} from "@catch/bindings";
import type { ChatApi } from "./chat-api";

type Read = (
  agent: string,
  sessionId: string,
  branchId: string | null,
  knownRevision: string | null,
) => Promise<ChatHistoryResponse>;

// Revisions are small; the histories they name are held weakly.
const REMEMBERED = 32;

/**
 * Remember each conversation's last revision for conditional IPC, so returning to one is not a full
 * transfer. React Query still owns each conversation's history: it is held here only weakly, and
 * once the query cache lets one go the next read is a full one.
 */
export function historyRefresh(read: Read): ChatApi["chatHistory"] {
  const known = new Map<string, { revision: string; history: WeakRef<ChatHistory> }>();
  const latest = new Map<string, number>();
  let request = 0;
  return async (agent, sessionId, branchId) => {
    const ticket = ++request;
    const key = JSON.stringify([agent, sessionId, branchId ?? null]);
    remember(latest, key, ticket);
    const prior = known.get(key);
    const history = prior?.history.deref();
    // Touch on access, so a late response never restores an evicted or superseded baseline.
    if (history !== undefined && prior !== undefined) remember(known, key, prior);
    const revision = history === undefined ? null : (prior?.revision ?? null);
    const result = await read(agent, sessionId, branchId ?? null, revision);
    if (result.kind === "unchanged") {
      if (history === undefined) throw new Error("History refresh has no prior revision");
      return history;
    }
    // A canceled IPC call can still finish; it must not replace a later request's baseline.
    if (latest.get(key) === ticket)
      remember(known, key, { revision: result.revision, history: new WeakRef(result.history) });
    return result.history;
  };
}

function remember<T>(map: Map<string, T>, key: string, value: T) {
  map.delete(key);
  map.set(key, value);
  const oldest = map.keys().next().value;
  if (map.size > REMEMBERED && oldest !== undefined) map.delete(oldest);
}
