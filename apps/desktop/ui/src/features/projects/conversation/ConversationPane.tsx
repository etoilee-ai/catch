import { useQuestions } from "./reading";
import { AssistantRuntimeProvider, useExternalStoreRuntime, type ThreadMessage } from "@assistant-ui/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState, type ReactNode } from "react";

import { useApi, type Artifact, type ChatEntry, type ChatRelay, type ChatSnapshot } from "../../../api";
import { useMessages } from "../../../lib/i18n";
import { chatCapabilitiesQuery, chatKeys, chatRelaysQuery } from "../../../queries/chat";
import { Button } from "../../../shared/Button";
import { ConversationContinue } from "./ConversationContinue";
import { Toast } from "../../../shared/Toast";
import type { ConversationSource } from "../../../shared/places";
import { ConnectionRecovery } from "./ConnectionRecovery";
import { Handoff } from "./Handoff";
import { ChatComposer, FollowupList } from "./ChatComposer";
import { ConversationContext, conversationSourceStatus, HistoryNotice } from "./ConversationContext";
import { ConversationHeader, type HeaderSlots } from "./ConversationHeader";
import { ConversationFind, useConversationFind } from "./ConversationFind";
import { useContextCopy } from "./useContextCopy";
import { useComposerHistory } from "./useComposerHistory";
import { useConversationFileReaders } from "./useFileReferencePreview";
import { useChatConnection } from "./useChatConnection";
import { useConversationDraft } from "./draft";
import { holdFollowups, useFollowups } from "./followups";
import { messages } from "./messages";
import { PaneClose } from "../../../shared/PaneClose";
import { useSourceEntryId, SourceHistoryNotice, sourceArtifactPath } from "./SourceHistoryNotice";
import { RequestCard } from "./RequestCard";
import { Transcript } from "./Transcript";
import { TranscriptSkeleton } from "./TranscriptSkeleton";
import type { TranscriptMode } from "./transcriptRows";
import { useCloseOnExclusion, useConversationSession } from "./useConversationSession";
import "./ConversationPane.css";
import "./LiveConversation.css";
import "./ChatActions.css";
import { ReadError } from "../../../widgets/ReadError";

/** The connection a hand-off started, or the one the user opened on this conversation. */
export interface Connection {
  runtimeId: string;
  agent: string;
  sessionId: string;
}

interface ConversationPaneProps extends HeaderSlots {
  agent: string;
  sessionId: string;
  excludedBy?: string | null;
  runtimeId?: string;
  source?: ConversationSource;
  artifactsReady?: boolean;
  focusRuntime?: string | null;
  onFocusRuntimeChange: (runtimeId: string | null) => void;
  span: ReactNode;
  archived?: boolean;
  /** What this conversation wrote, shown as cards where it was written. */
  artifacts: Artifact[];
  onPreview: (path: string) => void;
  /** A hand-off started a connection to another agent; the pane follows it. */
  onConnected: (connection: Connection) => void;
  onOpenRelay?: (relay: ChatRelay) => void;
  /** The connection reported the conversation it made, which the page can now show as this one. */
  onSessionKnown: (sessionId: string) => void;
  onClose: () => void;
}

/** Browses a recorded conversation and lets the user resume it with its agent. */
export function ConversationPane({
  agent,
  sessionId,
  excludedBy = "",
  runtimeId,
  source,
  artifactsReady = true,
  focusRuntime,
  onFocusRuntimeChange,
  span,
  archived,
  artifacts,
  onPreview,
  onConnected,
  onOpenRelay,
  onSessionKnown,
  onClose,
  ...headerSlots
}: ConversationPaneProps) {
  const api = useApi();
  const t = useMessages(messages);
  const query = useQueryClient();
  // The last action's rejection, kept whole so 「详情」 can show the system's own words.
  const [error, setError] = useState<{ error: unknown } | null>(null);
  const [chosenMode, setChosenMode] = useState<TranscriptMode>();
  const [branchMode, setBranchMode] = useState<TranscriptMode>("compact");
  const relays = useQuery(chatRelaysQuery(api));
  const session = useConversationSession({ agent, sessionId, runtimeId, source, onSessionKnown });
  const { view, transcriptView, currentId, located, branch, entries, sourceHistory } = session;
  const { history } = located;
  const phase = view?.phase;
  const occupied = phase === "occupied";
  const relay = relays.data?.find((each) => each.agent === agent && each.session_id === currentId);
  const mode = branch ? branchMode : (chosenMode ?? "compact");
  const capabilities = useQuery(chatCapabilitiesQuery(api));
  const capability = capabilities.data?.find((c) => c.agent === agent);
  const archivedOnly = history.data?.source_available === false;
  const sourceId = useSourceEntryId(entries, artifacts, sourceHistory && located.locate ? source : undefined);
  const pane = useRef<HTMLElement>(null);
  const scope = JSON.stringify([branch?.id, sourceHistory ? source : null, located.revision]);
  const questions = useQuestions(entries, mode, branch ? setBranchMode : setChosenMode, scope);
  const find = useConversationFind(pane, entries, questions, source);
  const running = view?.phase === "running" || view?.phase === "cancelling";
  const { stop, close } = useStopActions();
  const [unsent, setUnsent] = useState<string | null>(null);
  const { runtime, sending } = useConversationRuntime(entries, view, running, stop, setError, setUnsent);
  useConversationDraft(api, agent, currentId, runtime.thread.composer);
  const act = async (action: () => Promise<unknown>) => {
    setError(null);
    try {
      await action();
    } catch (e) {
      setError({ error: e });
    } finally {
      await query.invalidateQueries({ queryKey: chatKeys.all });
    }
  };
  const { copy: copyContext, note: copyNote } = useContextCopy(agent, currentId, act);
  const connection = useChatConnection({
    agent,
    sessionId: session.reported,
    close,
    onOpened: (snapshot) => {
      setError(null);
      session.showLive();
      onFocusRuntimeChange(snapshot.runtime_id);
      if (runtimeId)
        onConnected({
          runtimeId: snapshot.runtime_id,
          agent,
          sessionId: snapshot.session_id ?? session.reported,
        });
    },
    onError: (failure) => setError({ error: failure }),
  });
  const { handoff, opening, issue, oldCli } = connection;
  const resumeDisabled =
    opening ||
    !session.gone ||
    !currentId ||
    history.isPending ||
    (!archivedOnly &&
      (oldCli || capabilities.isPending || capabilities.isError || capability?.available === false));
  const connect = (failedRuntime?: string) => {
    setError(null);
    return connection.connect(failedRuntime);
  };
  const continueConversation = () => {
    if (archivedOnly) connection.showArchived();
    else void connect();
  };
  const { detail, referenceScope, files } = useConversationFileReaders(
    api,
    agent,
    currentId,
    transcriptView,
    branch?.id,
    history.data?.cwd,
  );
  const pending = view?.requests[0];
  const queued = useFollowups().some((item) => item.agent === agent && item.session === currentId);
  useCloseOnExclusion(session, excludedBy, onClose, () =>
    Boolean(
      opening ||
      handoff ||
      sending ||
      unsent ||
      queued ||
      issue ||
      connection.cliUpdate ||
      runtime.thread.composer.getState().text,
    ),
  );

  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <section className="pane conversation-pane" aria-label={t.title} ref={pane}>
        <ConversationHeader
          {...headerSlots}
          handoff={!!handoff}
          reading={{ mode, questions, child: !!branch }}
          close={<PaneClose label={t.closePane} onClose={onClose} />}
        >
          {!branch && !handoff && (
            <ConversationContinue
              agent={agent}
              connection={connection}
              connected={view !== undefined}
              currentId={currentId}
              archivedOnly={archivedOnly}
              disabled={resumeDisabled}
              subdued={issue !== null || capability?.available === false || capabilities.isError}
              onContinue={continueConversation}
              onCopy={copyContext}
              onClose={view && !occupied ? () => void act(() => close(view.runtime_id)) : undefined}
            />
          )}
        </ConversationHeader>
        <ConversationContext
          details={branch ? undefined : span}
          questionCount={!handoff && mode === "mine" ? questions.count : undefined}
          agent={view?.agent ?? agent}
          cwd={view ? view.cwd : history.data?.cwd}
          gitBranch={transcriptView ? undefined : history.data?.git_branch}
          sourceStatus={conversationSourceStatus(phase, pending?.kind, history.data?.source_available, t)}
          agentWorking={phase === "running" && !pending}
          live={!!view}
          archived={view ? archived : (history.data?.archived ?? archived)}
          relay={relay}
          openRelay={onOpenRelay}
          branches={transcriptView ? undefined : history.data?.branches}
          branch={branch}
          selectBranch={(next) => {
            if (find.open) find.leave();
            setBranchMode("compact");
            located.selectBranch(next);
          }}
          findOpen={find.open}
          showFind={find.show}
        />
        {find.open && <ConversationFind find={find} />}
        {handoff && (
          <Handoff
            key={handoff.mode}
            agent={agent}
            sessionId={currentId}
            recovering={handoff.mode === "recover"}
            initialDirectory={handoff.directory}
            close={connection.cancelHandoff}
            onStarted={(started) => {
              connection.dismiss();
              onConnected({
                runtimeId: started.runtime_id,
                agent: started.agent,
                sessionId: started.session_id ?? "",
              });
            }}
          />
        )}
        <div className="conversation-notes">
          {excludedBy && <p role="status">{t.excluded}</p>}
          <ConnectionRecovery
            agent={agent}
            connection={connection}
            view={view}
            branch={branch !== undefined}
            archivedOnly={archivedOnly}
            capabilities={capabilities}
            capabilityAvailable={capability?.available}
            error={error}
            currentId={currentId}
            connect={connect}
            close={(id) => void act(() => close(id))}
            copyContext={copyContext}
          />
          {unsent && (
            <UnsentDraft
              text={unsent}
              restore={() => {
                runtime.thread.composer.setText(unsent);
                setUnsent(null);
              }}
            />
          )}
          <HistoryNotice
            notice={transcriptView?.history_notice ?? (session.readHistory && history.data?.notice)}
          />
          {sourceHistory && (!branch || located.locate) && (
            <SourceHistoryNotice
              source={source!}
              locate={located.locate}
              missing={history.isSuccess && (source?.kind !== "artifact" || artifactsReady) && !sourceId}
              showLive={view && !occupied ? session.showLive : undefined}
            />
          )}
        </div>
        {handoff ? null : session.closedEmpty ? (
          <p className="transcript-empty">{t.closedEmpty}</p>
        ) : session.loading ? (
          <TranscriptSkeleton label={t.reading} />
        ) : session.failure ? (
          <ReadError
            title={t.failed}
            error={session.failure.error}
            onRetry={() => session.failure?.refetch()}
          />
        ) : (
          <Transcript
            key={scope}
            questions={questions}
            find={find}
            entries={entries}
            agent={view?.agent ?? agent}
            mode={mode}
            streamingEntryId={transcriptView?.streaming_entry_id}
            ongoing={running || transcriptView?.phase === "connecting"}
            loadDetail={detail}
            artifacts={branch ? undefined : artifacts}
            onPreview={onPreview}
            match={find.match}
            sourceId={questions.active ?? sourceId}
            artifactPath={sourceHistory && !questions.active ? sourceArtifactPath(source) : undefined}
            findRevision={find.findRevision}
            referenceScope={referenceScope}
            files={files}
          />
        )}
        {!sourceHistory && !handoff && view && view.requests.length > 0 && (
          <div className="chat-requests">
            {view.requests.map((request) => (
              <RequestCard key={request.id} request={request} runtimeId={view.runtime_id} />
            ))}
          </div>
        )}
        {!sourceHistory && !handoff && !branch && (
          <FollowupList
            agent={agent}
            session={currentId}
            composer={runtime.thread.composer}
            canRestore={phase === "ready" || phase === "running"}
          />
        )}
        {view && !sourceHistory && !occupied && !handoff && (
          <ChatComposer
            view={view}
            composer={runtime.thread.composer}
            focusOnReady={view.runtime_id === focusRuntime}
            onFocused={() => onFocusRuntimeChange(null)}
            onStop={() => act(() => stop(view.runtime_id))}
          />
        )}
        <Toast {...copyNote} />
      </section>
    </AssistantRuntimeProvider>
  );
}

function UnsentDraft({ text, restore }: { text: string; restore: () => void }) {
  const t = useMessages(messages);
  return (
    <div>
      <pre className="chat-unsent">{text}</pre>
      <Button onClick={restore}>{t.restore}</Button>
    </div>
  );
}

function useStopActions() {
  const query = useQueryClient();
  const api = useApi();
  const stop = (id: string) => {
    holdFollowups(query, id);
    return api.chatCancel(id);
  };
  const close = (id: string) => {
    holdFollowups(query, id);
    return api.chatClose(id);
  };
  return { stop, close };
}

function useConversationRuntime(
  entries: ChatEntry[],
  view: ChatSnapshot | undefined,
  running: boolean,
  stop: (id: string) => Promise<void>,
  setError: (failure: { error: unknown } | null) => void,
  setUnsent: (text: string | null) => void,
) {
  const api = useApi();
  const query = useQueryClient();
  const [sending, setSending] = useState(false);
  const composerHistory = useComposerHistory(entries);
  const runtime = useExternalStoreRuntime<ThreadMessage>({
    messageRepository: composerHistory,
    isRunning: running,
    isDisabled: !view || (view.phase !== "ready" && !running),
    isSendDisabled: view?.phase !== "ready",
    activeRunId: view ? `${view.runtime_id}/${view.turn}` : undefined,
    onNew: async (message) => {
      if (!view) return;
      const text = message.content
        .filter((part) => part.type === "text")
        .map((part) => part.text)
        .join("\n");
      setSending(true);
      setError(null);
      setUnsent(null);
      try {
        await api.chatPrompt(view.runtime_id, text);
      } catch (e) {
        setError({ error: e });
        setUnsent(text);
      }
      await query.invalidateQueries({ queryKey: chatKeys.all });
      setSending(false);
    },
    onCancel: async () => {
      if (view) await stop(view.runtime_id);
    },
  });
  return { runtime, sending };
}
