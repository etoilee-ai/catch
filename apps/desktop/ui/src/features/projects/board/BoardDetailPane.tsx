import { useState } from "react";
import { errorMessage, type Project, type Artifact, type ArtifactWrite, errorDetail } from "../../../api";
import { ConversationTime } from "./ConversationTime";
import { useLocale, useMessages } from "../../../lib/i18n";
import { Button } from "../../../shared/Button";
import { useConversationTitle } from "../../../shared/firstSentence";
import { Icon } from "../../../shared/Icon";
import { conversationPlace, type Opened, type Place } from "../../../shared/places";
import { SkeletonRows } from "../../../shared/states";
import { Tooltip } from "../../../shared/Tooltip";
import { ArtifactPreviewPane } from "../../../widgets/ArtifactPreviewPane";
import { previewMessages } from "../../../widgets/artifactPreviewMessages";
import { ConversationPane } from "../conversation/ConversationPane";
import { messages } from "../messages";
import { sessionKey } from "./tree";
import type { useBoardData } from "./useBoardData";
import { CopyableErrorState } from "../../../widgets/ProblemText";
import { LibraryEntry } from "../../../widgets/LibraryEntry";
import type { LibrarySource } from "../../../widgets/library-navigation";

export type ChatLayout = "auto" | "focus" | "list";

function ConversationLayoutActions({
  chatLayout,
  setChatLayout,
}: {
  chatLayout: ChatLayout;
  setChatLayout: (layout: ChatLayout) => void;
}) {
  const t = useMessages(messages);
  const focusAction = chatLayout === "focus" ? t.restoreChatLayout : t.focusChat;
  return (
    <>
      <Tooltip hint className="conversation-focus-action" content={focusAction}>
        {() => (
          <Button
            small
            variant="ghost"
            data-icon-only=""
            aria-label={focusAction}
            onClick={() => setChatLayout(chatLayout === "focus" ? "auto" : "focus")}
          >
            <Icon>
              <path
                d={
                  chatLayout === "focus"
                    ? "M3 9h6V3m6 0v6h6m0 6h-6v6m-6 0v-6H3"
                    : "M9 3H3v6m12-6h6v6m0 6v6h-6m-6 0H3v-6"
                }
              />
            </Icon>
          </Button>
        )}
      </Tooltip>
    </>
  );
}

export function BoardDetailPane({
  opened,
  searchTerm,
  data,
  projects,
  chatLayout,
  setChatLayout,
  focusRuntime,
  setFocusRuntime,
  projectLabel,
  open,
  openPane,
  show,
  showConversation,
  librarySource,
}: {
  opened: Opened;
  searchTerm: string | null;
  data: ReturnType<typeof useBoardData>;
  projects: Project[];
  chatLayout: ChatLayout;
  setChatLayout: (layout: ChatLayout) => void;
  focusRuntime: string | null;
  setFocusRuntime: (runtime: string | null) => void;
  projectLabel: (project: Project) => string;
  open: (place: Place) => void;
  openPane: (pane: Opened) => void;
  show: (pane?: Opened) => void;
  showConversation: (pane: Extract<Opened, { kind: "conversation" }>) => void;
  librarySource: LibrarySource;
}) {
  const t = useMessages(messages);
  const previewText = useMessages(previewMessages);
  const locale = useLocale();
  const titleOf = useConversationTitle();
  const { conversations } = data;
  const allArtifacts = data.artifacts.data ?? [];
  const openedKey =
    opened.kind === "conversation" ? sessionKey({ agent: opened.agent, session_id: opened.sessionId }) : null;
  const { openedConversation, session } = useOpenedSession(data, openedKey);
  if (opened.kind === "conversation") {
    const conversation = openedConversation;
    // A pending read must not reset a decision made for the same term before a refresh.
    const waiting = data.reading || !data.search.isSuccess || data.search.isFetching;
    const excludedBy = searchTerm !== "" && waiting ? null : conversation ? "" : searchTerm;

    const chatProject = session && projects.find((each) => each.id === session.project_id);
    const span =
      session?.started_at == null || session.updated_at == null ? (
        ""
      ) : (
        <ConversationTime
          from={session.started_at}
          to={session.updated_at}
          count={t.messageCount(session.turn_count)}
        />
      );
    return (
      <ConversationPane
        // A connection's pane stays the same pane when its conversation becomes known.
        key={opened.runtimeId === undefined ? `${opened.agent}:${opened.sessionId}` : opened.runtimeId}
        excludedBy={excludedBy}
        agent={opened.agent}
        sessionId={opened.sessionId}
        runtimeId={opened.runtimeId}
        source={opened.source}
        artifactsReady={data.artifacts.isSuccess}
        focusRuntime={focusRuntime}
        onFocusRuntimeChange={setFocusRuntime}
        archived={session?.archived}
        span={span}
        header={
          <div className="conversation-context" data-excluded={!!excludedBy || undefined}>
            {session && <strong>{titleOf(session)}</strong>}
            {chatProject && <small>{projectLabel(chatProject)}</small>}
          </div>
        }
        headerActions={
          <>
            <div className="conversation-library-entry">
              <LibraryEntry source={librarySource} conversation={opened} />
            </div>
            <ConversationLayoutActions chatLayout={chatLayout} setChatLayout={setChatLayout} />
          </>
        }
        headerNavigation={
          <Button
            small
            variant="ghost"
            data-conversation-list-action=""
            onClick={() => setChatLayout("list")}
          >
            <Icon size={13}>
              <path d="m15 6-6 6 6 6" />
            </Icon>
            {t.showChatList}
          </Button>
        }
        artifacts={conversation?.artifacts ?? allArtifacts.filter((each) => sessionKey(each) === openedKey)}
        onPreview={(path) => show({ kind: "artifact", path })}
        onConnected={(connection) => openPane({ kind: "conversation", ...connection })}
        onOpenRelay={(relay) =>
          open({
            page: "projects",
            projectId: relay.source_project_id ?? null,
            open: { kind: "conversation", agent: relay.source_agent, sessionId: relay.source_session_id },
          })
        }
        onSessionKnown={(sessionId) => openPane({ ...opened, sessionId })}
        onClose={() => show()}
      />
    );
  }
  const artifact = allArtifacts.find((each) => each.path === opened.path);
  if (artifact === undefined) {
    return (
      <section className="pane" aria-label={previewText.preview}>
        {data.readingArtifacts ? (
          <SkeletonRows count={6} label={previewText.readingPreview} />
        ) : (
          <CopyableErrorState
            title={previewText.cannotPreview}
            detail={
              data.artifacts.isError ? errorMessage(data.artifacts.error, locale) : previewText.fileMissing
            }
            technical={data.artifacts.isError ? errorDetail(data.artifacts.error) : null}
            onRetry={() => data.artifacts.refetch()}
          />
        )}
      </section>
    );
  }
  const writer = conversations.find((each) => sessionKey(each.session) === sessionKey(artifact));
  const artifactProject = projects.find((each) => each.id === artifact.project_id);
  return (
    <ArtifactPreviewPane
      key={artifact.path}
      artifact={artifact}
      project={
        artifactProject === undefined
          ? undefined
          : { ...artifactProject, label: projectLabel(artifactProject) }
      }
      conversation={writer === undefined ? null : (titleOf(writer.session) ?? t.noWords)}
      onOpenConversation={(_trigger, write) =>
        openArtifactConversation(artifact, write, open, showConversation)
      }
      onClose={() => show()}
    />
  );
}

function openArtifactConversation(
  artifact: Artifact,
  write: ArtifactWrite | undefined,
  open: (place: Place) => void,
  showConversation: (pane: Extract<Opened, { kind: "conversation" }>) => void,
) {
  const source = {
    kind: "artifact" as const,
    path: write?.path ?? artifact.path,
    recordId: write?.record_id,
  };
  if (write && write.project_id !== artifact.project_id) {
    open(conversationPlace(write, source));
  } else {
    showConversation({
      kind: "conversation",
      agent: write?.agent ?? artifact.agent,
      sessionId: write?.session_id ?? artifact.session_id,
      source,
    });
  }
}

function useOpenedSession(data: ReturnType<typeof useBoardData>, openedKey: string | null) {
  const openedConversation = data.conversations.find((each) => sessionKey(each.session) === openedKey);
  // A search can hide the row that supplied the header, including a match beyond the first page.
  const [lastSession, setLastSession] = useState(openedConversation?.session);
  const current =
    openedConversation?.session ?? data.sessions.data?.sessions.find((s) => sessionKey(s) === openedKey);
  const retained =
    current ?? (lastSession && sessionKey(lastSession) === openedKey ? lastSession : undefined);
  if (retained !== lastSession) setLastSession(retained);
  return { openedConversation, session: retained };
}
