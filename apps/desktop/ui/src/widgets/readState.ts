import { isNoDataYet } from "../api";
import { useSyncExplains } from "./SyncFailure";

/**
 * What a region shows for one read (apps/desktop/AGENTS.md): nothing it would decide until the read
 * answers, the first sync's progress while it runs, nothing of its own for a failure the page's sync
 * recovery explains, the failure, or the data. Data already read stays ready through a failed
 * refresh.
 */
export type ReadState<T> =
  | { kind: "reading" }
  | { kind: "first-sync" }
  | { kind: "after-sync"; error: unknown }
  | { kind: "failed"; error: unknown }
  | { kind: "ready"; data: T; refreshing: boolean };

/** The part of a query result that decides its `ReadState`. */
export type Read<T> = { data: T | undefined; error: unknown; isError: boolean; isFetching: boolean };

export function readState<T>(read: Read<T>, explainedBySync: (error: unknown) => boolean): ReadState<T> {
  if (read.data !== undefined) return { kind: "ready", data: read.data, refreshing: read.isFetching };
  if (!read.isError) return { kind: "reading" };
  if (isNoDataYet(read.error)) return { kind: "first-sync" };
  if (explainedBySync(read.error)) return { kind: "after-sync", error: read.error };
  return { kind: "failed", error: read.error };
}

/** Whether nothing is known yet: the read has not answered, or the first sync has read nothing. */
export function isWaiting(state: ReadState<unknown>): boolean {
  return state.kind === "reading" || state.kind === "first-sync";
}

/**
 * `readState` against the sync failure the page shows (`SyncFailureContext`): on a page that shows
 * no sync recovery, a failed read is the region's to report.
 */
export function useReadState<T>(read: Read<T>): ReadState<T> {
  return readState(read, useSyncExplains());
}
