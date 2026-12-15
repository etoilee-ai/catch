import { useEffect, useRef, useState } from "react";

import { isExitUnconfirmed, useApi, type AppUpdate, errorDetail } from "../../api";
import { useUpdateCheckSchedule } from "./useUpdateCheckSchedule";

const CHECK_INTERVAL = 60 * 60_000;
const READ_VERSION_KEY = "catch.read-update-version";

type UpdateState =
  | { kind: "idle" | "checking" | "current" }
  | { kind: "check-failed"; failure: unknown; detail: string | null }
  | {
      kind: "available" | "downloaded" | "restart-required";
      update: AppUpdate;
      /** Why the last step failed, as the shell rejected it; absent when it did not fail. */
      failure?: unknown;
      /** The failing system's own words behind `failure`, for 「详情」. */
      detail?: string | null;
      backendStopped?: boolean;
      /** Catch could not confirm that its background work exited, so nothing was installed. */
      exitUnconfirmed?: boolean;
    }
  | { kind: "confirming"; update: AppUpdate; conversations: number }
  | { kind: "downloading"; update: AppUpdate; progress: number | null }
  | { kind: "installing"; update: AppUpdate; conversations?: number };

/** What the rail says about an update that is not yet running: found, downloading, or waiting for a restart. */
export type PendingUpdate = {
  phase: "available" | "downloading" | "ready" | "installing";
  version: string;
  failed: boolean;
};

function pendingUpdate(state: UpdateState): PendingUpdate | null {
  switch (state.kind) {
    case "available":
    case "downloading":
      return { phase: state.kind, version: state.update.version, failed: "failure" in state };
    case "downloaded":
    case "confirming":
    case "restart-required":
      return { phase: "ready", version: state.update.version, failed: "failure" in state };
    case "installing":
      return { phase: "installing", version: state.update.version, failed: false };
    default:
      return null;
  }
}

function readVersion(): string | null {
  try {
    return localStorage.getItem(READ_VERSION_KEY);
  } catch {
    return null;
  }
}

/** The app frame keeps this alive so navigating out of Settings never stops a download. */
export function useAppUpdates(viewingGeneral: boolean) {
  const { updates, prepareAppUpdate, track } = useApi();
  const [state, setState] = useState<UpdateState>({ kind: "idle" });
  const [seenVersion, setSeenVersion] = useState(readVersion);
  const busy = useRef(false);
  const lastCheck = useRef<number | null>(null);
  const version = "update" in state ? state.update.version : null;

  // A version shown in General immediately counts as read, even if its check finished on this page.
  if (viewingGeneral && version !== null && version !== seenVersion) setSeenVersion(version);

  useEffect(() => {
    if (seenVersion === null) return;
    try {
      localStorage.setItem(READ_VERSION_KEY, seenVersion);
    } catch {
      // The update is still read for this session when persistent storage is unavailable.
    }
  }, [seenVersion]);

  async function check(manual: boolean) {
    if (updates === null || busy.current || "update" in state) return;
    if (
      !manual &&
      (!navigator.onLine || (lastCheck.current !== null && Date.now() - lastCheck.current < CHECK_INTERVAL))
    )
      return;
    lastCheck.current = Date.now();
    busy.current = true;
    setState({ kind: "checking" });
    try {
      const update = await updates.check();
      if (update === null) setState({ kind: "current" });
      else await downloadUpdate(update, setState);
    } catch (error) {
      setState(manual ? { kind: "check-failed", failure: error, detail: errorDetail(error) } : state);
    } finally {
      busy.current = false;
    }
  }

  useUpdateCheckSchedule(updates !== null, () => void check(false));

  async function download() {
    if (busy.current || state.kind !== "available") return;
    busy.current = true;
    try {
      await downloadUpdate(state.update, setState);
    } finally {
      busy.current = false;
    }
  }

  async function installAndRestart(allowInterrupt = false) {
    if (
      updates === null ||
      busy.current ||
      (state.kind !== "downloaded" && state.kind !== "restart-required" && state.kind !== "confirming")
    )
      return;
    const { update } = state;
    let installed = state.kind === "restart-required";
    let backendStopped = ("backendStopped" in state && state.backendStopped === true) || installed;
    let attempted = false;
    busy.current = true;
    setState({
      kind: "installing",
      update,
      ...(state.kind === "confirming" ? { conversations: state.conversations } : {}),
    });
    try {
      const conversations = await prepareAppUpdate(allowInterrupt);
      if (conversations !== null) {
        setState({ kind: "confirming", update, conversations });
        return;
      }
      backendStopped = true;
      if (!installed) {
        attempted = true;
        // Written before the install, which on Windows exits Catch: the next launch counts it.
        await track({ event: "update_starting" });
        await update.install();
        installed = true;
        void update.close().catch(() => {});
      }
      await updates.restart();
    } catch (error) {
      // A success is counted as the new version first starts.
      if (attempted && !installed) void track({ event: "update_failed" });
      setState({
        kind: installed ? "restart-required" : "downloaded",
        update,
        failure: error,
        detail: errorDetail(error),
        backendStopped,
        exitUnconfirmed: isExitUnconfirmed(error),
      });
    } finally {
      busy.current = false;
    }
  }

  return {
    supported: updates !== null,
    unread: version !== null && version !== seenVersion && !viewingGeneral,
    // Unlike `unread`, this stays until the new version runs, so a read but uninstalled update is not lost.
    pending: pendingUpdate(state),
    state,
    check: () => void check(true),
    download: () => void download(),
    installAndRestart: () => void installAndRestart(),
    confirmInstall: () => void installAndRestart(true),
    cancelInstall: () => {
      if (state.kind === "confirming") setState({ kind: "downloaded", update: state.update });
    },
  };
}

/** A background download never stops work or advances into installation. */
async function downloadUpdate(
  update: AppUpdate,
  setState: (state: UpdateState | ((previous: UpdateState) => UpdateState)) => void,
) {
  setState({ kind: "downloading", update, progress: null });
  try {
    await update.download((progress) =>
      setState((previous) => (previous.kind === "downloading" ? { ...previous, progress } : previous)),
    );
    setState({ kind: "downloaded", update });
  } catch (error) {
    setState({ kind: "available", update, failure: error, detail: errorDetail(error) });
  }
}
