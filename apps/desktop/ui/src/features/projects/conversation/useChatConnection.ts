import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { chatDirectoryError, chatSetupError, useApi, type ChatSnapshot } from "../../../api";
import { useMessages } from "../../../lib/i18n";
import { chatKeys } from "../../../queries/chat";
import { messages } from "./messages";

type ReopenIssue = { kind: "archived" } | { kind: "failed"; error: unknown };
type ReopenStatus = { kind: "idle" } | ReopenIssue;
type ConnectionState =
  | ReopenStatus
  | { kind: "opening" }
  | { kind: "cli-update" }
  | { kind: "choosing-directory"; previous: Extract<ReopenIssue, { kind: "failed" }> }
  | { kind: "handoff"; mode: "switch" | "recover"; directory: string | null; previous: ReopenStatus };

const IDLE = { kind: "idle" } as const;

export function useChatConnection({
  agent,
  sessionId,
  close,
  onOpened,
  onError,
}: {
  agent: string;
  sessionId: string;
  close: (runtimeId: string) => Promise<void>;
  onOpened: (snapshot: ChatSnapshot) => void;
  onError: (error: unknown) => void;
}) {
  const [state, setState] = useState<ConnectionState>(IDLE);
  const api = useApi();
  const query = useQueryClient();
  const t = useMessages(messages);
  const choosingDirectory = state.kind === "choosing-directory";
  const opening = state.kind === "opening";
  const handoff = state.kind === "handoff" ? state : null;
  const issue =
    state.kind === "choosing-directory"
      ? state.previous
      : state.kind === "failed" || state.kind === "archived"
        ? state
        : null;
  const missingDirectory = issue?.kind === "failed" ? chatDirectoryError(issue.error) : null;
  const oldCli = issue?.kind === "failed" && chatSetupError(issue.error)?.code === "old_cli";
  const missingCli = issue?.kind === "failed" && chatSetupError(issue.error)?.code === "missing_cli";

  const connect = async (failedRuntime?: string) => {
    if (opening || choosingDirectory || handoff) return;
    setState({ kind: "opening" });
    try {
      if (failedRuntime !== undefined) await close(failedRuntime);
      const snapshot = await api.chatOpen(agent, sessionId);
      setState(IDLE);
      onOpened(snapshot);
    } catch (error) {
      setState({ kind: "failed", error });
    } finally {
      await query.invalidateQueries({ queryKey: chatKeys.all });
    }
  };

  const chooseDirectory = async () => {
    if (state.kind !== "failed") return;
    setState({ kind: "choosing-directory", previous: state });
    try {
      const directory = await api.pickDirectory(t.chooseWorkingDirectory);
      setState(directory === null ? state : { kind: "handoff", mode: "recover", directory, previous: state });
    } catch (error) {
      setState(state);
      onError(error);
    }
  };

  const startHandoff = (mode: "switch" | "recover") => {
    if (opening || choosingDirectory || handoff) return;
    setState({ kind: "handoff", mode, directory: null, previous: issue ?? IDLE });
  };

  return {
    opening,
    choosingDirectory,
    handoff,
    issue,
    missingDirectory,
    oldCli,
    missingCli,
    cliUpdate: state.kind === "cli-update",
    showCliUpdate: () => setState({ kind: "cli-update" }),
    connect,
    chooseDirectory,
    startHandoff,
    showArchived: () => setState({ kind: "archived" }),
    dismiss: () => setState(IDLE),
    cancelHandoff: () => {
      if (handoff) setState(handoff.previous);
    },
  };
}
