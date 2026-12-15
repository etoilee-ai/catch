import type { ReactNode } from "react";

import { ReadError } from "./ReadError";
import { useReadState, type Read } from "./readState";
import { AfterSync, failedWithSync, SyncFailure, type SyncFailureInfo } from "./SyncFailure";

/**
 * What a region shows for one read, by the rules in apps/desktop/AGENTS.md: the data once read, or
 * what stands in for it (`shown`) until then. A page reading what it is about passes the sync
 * failure it knows of: a failure the sync explains then shows the sync's recovery in its place, as
 * `recovery`, so the page's other sections can defer to it (`SyncFailureContext`).
 */
export type ReadView<T> =
  | { ready: true; data: T }
  | { ready: false; shown: ReactNode; failed: boolean; recovery: SyncFailureInfo | null };

export function useReadView<T>(
  read: Read<T> & { refetch: () => unknown },
  {
    title,
    reading,
    firstSync = reading,
    incomplete,
    syncFailure = null,
  }: {
    /** What could not be read, titling its failure. */
    title: string;
    /** What shows until the read answers: a skeleton of its shape. */
    reading: ReactNode;
    /** What shows while the first sync has read nothing yet; the skeleton unless the page shows progress. */
    firstSync?: ReactNode;
    /** What a failed read shows when a finished sync missed sources, which explains it. */
    incomplete?: ReactNode;
    syncFailure?: SyncFailureInfo | null;
  },
): ReadView<T> {
  const state = useReadState(read);
  const instead = (shown: ReactNode, failed = false) => ({
    ready: false as const,
    shown,
    failed,
    recovery: null,
  });
  switch (state.kind) {
    case "ready":
      return { ready: true, data: state.data };
    case "reading":
      return instead(reading);
    case "first-sync":
      return instead(firstSync);
    case "after-sync":
      return instead(<AfterSync />, true);
    case "failed":
      if (incomplete !== undefined) return instead(incomplete, true);
      if (failedWithSync(syncFailure, state.error)) {
        return {
          ready: false,
          shown: <SyncFailure failure={syncFailure} />,
          failed: true,
          recovery: syncFailure,
        };
      }
      return instead(<ReadError title={title} error={state.error} onRetry={() => read.refetch()} />, true);
  }
}
