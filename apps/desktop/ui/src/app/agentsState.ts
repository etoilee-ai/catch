import { errorMessage, isNoDataYet, type SourceHealth, type SyncState } from "../api";
import type { Locale } from "../lib/i18n";

/**
 * The sources' health as the entry has it: what was read last and, when the latest read failed, why.
 * Before the first sync finishes there is nothing to read yet, which is not a failure.
 */
export type HealthRead = { sources: SourceHealth[] | undefined; problem: string | null };

export function healthRead(
  {
    data,
    error,
  }: {
    data: SourceHealth[] | undefined;
    error: unknown;
  },
  locale: Locale,
): HealthRead {
  return {
    sources: data,
    problem: error === null || isNoDataYet(error) ? null : errorMessage(error, locale),
  };
}

/**
 * How the Agents stand as a whole. The dot and the entry's accessible name both follow it, so what
 * is drawn and what is announced agree.
 */
export type AgentsState =
  | { kind: "reading"; files: { done: number; total: number } | null }
  | { kind: "reindexing"; files: { done: number; total: number } }
  | { kind: "waiting" }
  | { kind: "healthFailed" }
  | { kind: "unknown" }
  | { kind: "attention"; count: number }
  | { kind: "incomplete" }
  | { kind: "failed" }
  | { kind: "synced" };

/**
 * The one order of priority: a read in progress or what was read parsed again, then waiting for
 * `catch sync` to let go of the store, then a failed sync, then the latest source health and any
 * records still unread.
 */
export function agentsState(sync: SyncState | undefined, health: HealthRead): AgentsState {
  if (sync?.state === "importing") return { kind: "reading", files: { done: sync.done, total: sync.total } };
  if (sync?.state === "starting") return { kind: "reading", files: null };
  if (sync?.state === "reindexing")
    return { kind: "reindexing", files: { done: sync.done, total: sync.total } };
  // Catch reads nothing while `catch sync` holds the store, so what the sources say is not news.
  if (sync?.state === "waiting_for_writer") return { kind: "waiting" };
  if (sync?.state === "failed") return { kind: "failed" };
  // Health that could not be read, or refreshed, says nothing about how the Agents stand now.
  if (health.problem !== null) return { kind: "healthFailed" };
  if (sync === undefined || health.sources === undefined) return { kind: "unknown" };
  const attention = health.sources.filter((source) => source.unreadable.length > 0).length;
  if (attention > 0) return { kind: "attention", count: attention };
  // A finished sync can report what it could not read before the sources' health lists it, so it
  // is said apart from one that did not finish.
  if (sync.state === "synced_with_errors") return { kind: "incomplete" };
  return { kind: "synced" };
}

/** How one Agent's sources stand, as its row in the entry's card says. */
export type AgentStatus =
  | { kind: "unreadable"; count: number }
  | { kind: "lastSynced"; at: number }
  | { kind: "notSynced" }
  | { kind: "noConversations" }
  | { kind: "synced" };

/**
 * Conversations held from an earlier run prove nothing about this one: an Agent counts as synced
 * only once a sync has read all of its files since Catch started (`last_synced`), and not while the
 * latest sync has failed. While `catch sync` holds the store Catch cannot sync at all, so an Agent
 * read in full before, by an earlier run or by `catch sync`, says when instead
 * (`last_complete_sync`). Records Catch could not read come first, whatever the sync did.
 */
export function agentStatus(source: SourceHealth, sync: SyncState | undefined): AgentStatus {
  if (source.unreadable.length > 0) return { kind: "unreadable", count: source.unreadable.length };
  if (sync?.state === "waiting_for_writer" && source.last_complete_sync !== null)
    return { kind: "lastSynced", at: source.last_complete_sync };
  if (source.last_synced === null || sync?.state === "failed") return { kind: "notSynced" };
  if (source.sessions === 0) return { kind: "noConversations" };
  return { kind: "synced" };
}
