import { useEffect, useRef, useState } from "react";
import type { ChatEntry, ChatSnapshot } from "../../../api";
import type { ConversationSource } from "../../../shared/places";
import { useChatRuntimes } from "../../../widgets/chatRuntimes";
import { useChatSnapshot, useCloseFailedOnLeave } from "./updates";
import { useLocatedHistory } from "./useLocatedHistory";

const NO_ENTRIES: ChatEntry[] = [];

// Only a runtime list refreshed since the pane opened can establish that a
// followed connection is gone. A handoff may not have a recorded session yet.
export function transcriptSource({
  phase,
  locating,
  hasSession,
  waitingForRuntime,
}: {
  phase: ChatSnapshot["phase"] | undefined;
  locating: boolean;
  hasSession: boolean;
  waitingForRuntime: boolean;
}) {
  if (phase === undefined) return waitingForRuntime ? "waiting" : "history";
  // Live protocol messages have their own IDs. Locate sources in recorded history.
  if (locating || phase === "occupied" || (phase === "connecting" && hasSession)) return "history";
  return "live";
}

interface Session {
  agent: string;
  sessionId: string;
  runtimeId?: string;
  source?: ConversationSource;
  onSessionKnown: (id: string) => void;
}

export function useConversationSession({ agent, sessionId, runtimeId, source, onSessionKnown }: Session) {
  const active = useChatRuntimes();
  const selected =
    active.data?.find((r) => r.runtime_id === runtimeId && r.phase !== "closed") ??
    active.data?.find((r) => r.agent === agent && r.session_id === sessionId && r.phase !== "closed");
  const live = useChatSnapshot(selected?.runtime_id);
  const view = live.data?.snapshot ?? selected;
  const [liveSource, setLiveSource] = useState<ConversationSource>();
  const sourceHistory = source !== undefined && liveSource !== source;
  const [following] = useState(() => Date.now());
  const waitingForRuntime =
    runtimeId !== undefined && (active.data === undefined || active.dataUpdatedAt < following);
  const origin = transcriptSource({
    phase: view?.phase,
    locating: sourceHistory,
    hasSession: sessionId !== "",
    waitingForRuntime,
  });
  const transcriptView = origin === "live" ? view : undefined;
  const readHistory = origin === "history";
  const gone = readHistory && view === undefined;
  useCloseFailedOnLeave(view);
  const reported = useReportedSession(sessionId, view?.session_id, onSessionKnown);
  const currentId = view?.session_id ?? reported;
  const located = useLocatedHistory(agent, reported, readHistory, sourceHistory ? source : undefined);
  const { history } = located;
  const branch = transcriptView ? undefined : located.branch;
  const entries = transcriptView?.entries ?? history.data?.entries ?? NO_ENTRIES;
  const transcript = transcriptView ? live : readHistory ? history : undefined;
  return {
    view,
    loading: !transcript || transcript.isPending,
    failure: transcript?.isError ? transcript : undefined,
    transcriptView,
    readHistory,
    gone,
    closedEmpty: gone && reported === "",
    reported,
    currentId,
    located,
    branch,
    entries,
    sourceHistory,
    showLive: () => setLiveSource(source),
    checkingRuntime: active.isPending || active.isFetching || (!!selected && live.isFetching),
    runtimeError: active.isError || live.isError,
  };
}

// Decide once for each exclusion. Completing a turn or clearing a draft must not then hide the pane.
export function useCloseOnExclusion(
  session: ReturnType<typeof useConversationSession>,
  excludedBy: string | null,
  onClose: () => void,
  hasWork: () => boolean,
) {
  const decided = useRef(excludedBy);
  useEffect(() => {
    if (excludedBy === null || decided.current === excludedBy) return;
    if (!excludedBy) {
      decided.current = "";
      return;
    }
    if (session.checkingRuntime) return;
    decided.current = excludedBy;
    const { view } = session;
    const idle = !view || view.phase === "ready";
    if (idle && !view?.requests[0] && !session.runtimeError && !hasWork()) onClose();
  });
}

function useReportedSession(
  sessionId: string,
  connectedId: string | null | undefined,
  onSessionKnown: (id: string) => void,
) {
  // A hand-off's connection starts without a conversation and reports one once its agent made it;
  // the pane keeps it, as the conversation to show once the connection closes.
  const [reported, setReported] = useState(sessionId);
  if (connectedId && connectedId !== reported) setReported(connectedId);
  useEffect(() => {
    if (reported !== "" && reported !== sessionId) onSessionKnown(reported);
  }, [reported, sessionId, onSessionKnown]);
  return reported;
}
