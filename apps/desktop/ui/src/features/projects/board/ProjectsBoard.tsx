import { useNow } from "../../../lib/now";
import { WindowDragRegion } from "../../../shared/WindowDragRegion";
import { useRef, useState, Fragment, type ReactNode } from "react";

import {
  isConfirmedProject,
  pendingProjectId,
  type Project,
  errorDetail,
  failureSentence,
} from "../../../api";
import { useLocale, useMessages } from "../../../lib/i18n";
import { useAgentName, useAgents } from "../../../widgets/agents";
import { GroupingNotices, PendingGroupBand } from "../../../widgets/GroupingNotices";
import { Button } from "../../../shared/Button";
import { FilterMenu } from "../../../shared/FilterMenu";
import { ProjectSquare } from "../../../shared/marks";
import { MoreMenu } from "../../../shared/MoreMenu";
import { searchPromptSource, type Opened, type Place } from "../../../shared/places";
import { useProjectLabel } from "../../../shared/projectLabels";
import { SearchField } from "../../../shared/SearchField";
import { SkeletonRows } from "../../../shared/states";
import { ProblemText } from "../../../widgets/ProblemText";
import { messages } from "../messages";
import { BoardFooter } from "./BoardFooter";
import { BoardDetailPane, type ChatLayout } from "./BoardDetailPane";
import { useTreeDisclosure } from "./useTreeDisclosure";
import { PendingChats } from "./PendingChats";
import { ProjectBand } from "./ProjectBand";
import { ProjectTree } from "./ProjectTree";
import { TimelineHistory, TimelineRange } from "./TimelineNavigation";
import { Splitter, TREE_WIDTH } from "./Splitter";
import { startOfDay, timeWindow, type Range } from "./timeline";
import { sessionKey, treeRows, type Conversation } from "./tree";
import { useBoardData } from "./useBoardData";
import { useBoardSelection } from "./useBoardSelection";
import { useBoardEscape } from "./useBoardEscape";
import "./Board.css";
import { ReadError } from "../../../widgets/ReadError";
import { LibraryEntry } from "../../../widgets/LibraryEntry";

/**
 * The projects page (the design's 全部项目 and project pages): what was said where, in a list of
 * projects, conversations and the artifacts they wrote, beside one timeline of when each ran. A
 * conversation or artifact opens in a pane in the timeline's place. `project` is the one project
 * shown, or `null` for every project; `opened` is what the pane shows.
 */
export function ProjectsBoard({
  projects,
  project,
  opened,
  open,
  filters: { agent, archived },
  onFilters,
}: {
  projects: Project[];
  project: Project | null;
  opened: Opened | undefined;
  open: (place: Place) => void;
  /** The Agent (`""`: every one) and whether archived conversations show, kept across projects. */
  filters: { agent: string; archived: boolean };
  onFilters: (filters: { agent: string; archived: boolean }) => void;
}) {
  const t = useMessages(messages);
  const locale = useLocale();
  const agents = useAgents().data ?? [];
  const agentName = useAgentName();
  const now = useNow().getTime();
  const disclosure = useTreeDisclosure();
  const { typed, query } = disclosure;
  // One project's page looks back over its week; every project's starts from today.
  const [range, setRange] = useState<Range>(project === null ? "today" : "week");
  const [located, setLocated] = useState<{ key: string; at: number } | null>(null);
  const [width, setWidth] = useState(TREE_WIDTH.start);
  const list = useRef<HTMLDivElement>(null);
  const searchField = useRef<HTMLInputElement>(null);
  const [chatLayout, setChatLayout] = useState<ChatLayout>("auto");
  const [focusRuntime, setFocusRuntime] = useState<string | null>(null);
  const hasChat = opened?.kind === "conversation";
  const data = useBoardData({
    projectId: project?.id ?? null,
    agent: agent === "" ? null : agent,
    archived,
    query,
    activityDay: located?.at ?? now,
  });
  const { conversations } = data;
  const openPane = (next?: Opened) =>
    open({ page: "projects", projectId: project?.id ?? null, fromList: true, open: next });
  const show = (next?: Opened) => {
    setFocusRuntime(null);
    openPane(next);
  };
  const showConversation = (next: Extract<Opened, { kind: "conversation" }>) => {
    setChatLayout("auto");
    show(next);
  };
  const earliest = earliestToday(conversations, startOfDay(now));
  const window =
    opened === undefined
      ? timeWindow(range, now, Number.isFinite(earliest) ? earliest : null, locale, located?.at ?? null)
      : null;
  const selection = useBoardSelection(
    list,
    opened,
    data,
    project !== null && agent === "" && !archived && typed === "",
  );
  const rows = treeRows(conversations, projects, project === null, disclosure.closed, disclosure.unfolded);
  const projectLabel = useProjectLabel([
    ...projects,
    ...rows.flatMap((row) => (row.kind === "project" ? [row.project] : [])),
  ]);
  const problems = boardProblems(data, t, locale, query);

  let tree;
  if (data.reading) tree = <SkeletonRows count={6} label={t.readingSessions} />;
  else if (query !== "" && data.search.isError && data.search.data === undefined)
    // A failed search found nothing to say "never said" about: the reason, and another try.
    tree = (
      <ReadError title={t.cannotSearch} error={data.search.error} onRetry={() => data.search.refetch()} />
    );
  else if (data.sessions.data === undefined)
    tree = (
      <ReadError
        title={project === null ? t.cannotReadConversations : t.cannotReadProjectConversations}
        error={data.sessions.error}
        onRetry={() => data.sessions.refetch()}
      />
    );
  else
    tree = (
      <ProjectTree
        rows={rows}
        reading={boardReading(data, t)}
        pending={<PendingChats onOpen={showConversation} />}
        window={window}
        now={now}
        selection={selection}
        navigation={{
          ...located,
          locate: (conversation, at) => setLocated({ key: sessionKey(conversation.session), at }),
        }}
        emptyQuery={query !== "" && conversations.length === 0 ? query : null}
        projectLabel={projectLabel}
        onToggleProject={disclosure.toggleProject}
        onToggleArtifacts={disclosure.toggleArtifacts}
        onOpenConversation={(conversation) => showConversation(searchedConversation(conversation))}
        onOpenArtifact={(artifact) => show({ kind: "artifact", path: artifact.path })}
        footer={
          <BoardFooter
            data={data}
            query={query}
            agentLabel={agent === "" ? "" : agentName(agent)}
            showEmptyArtifacts={
              project !== null &&
              query === "" &&
              conversations.length > 0 &&
              data.artifacts.isSuccess &&
              data.artifacts.data.length === 0
            }
          />
        }
      />
    );

  useBoardEscape({
    search: typed,
    clearSearch: disclosure.clearSearch,
    paneOpen: opened !== undefined,
    closePane: () => show(),
    list,
    searchField,
  });

  return (
    <div className="board" data-chat-layout={hasChat ? chatLayout : undefined}>
      {project !== null && project.id !== pendingProjectId && (
        <ProjectBand project={project} label={projectLabel(project)} opened={opened} />
      )}
      {project?.id === pendingProjectId && <PendingGroupBand />}
      <BoardToolbar>
        {project === null && <AllProjectsHeading data={data} projects={projects} />}
        <SearchField
          compact
          label={t.searchLabel}
          placeholder={t.searchPlaceholder}
          value={typed}
          inputRef={searchField}
          onChange={disclosure.setSearch}
        />
        <div className="board-toolbar-options">
          {project === null && (
            <FilterMenu
              compact
              value=""
              // Choosing a project shows its page, as choosing it in the rail does.
              onChange={(id) =>
                id !== "" && open({ page: "projects", projectId: id.slice(1), fromList: true })
              }
              options={[
                { value: "", label: t.everyProject },
                ...projects.map((each) => ({
                  // Unclassified conversations have the empty project id, so every value carries a prefix.
                  value: `/${each.id}`,
                  label: projectLabel(each),
                  mark: <ProjectSquare color={each.color} />,
                  count: each.session_count,
                })),
              ]}
            />
          )}
          <FilterMenu
            compact
            value={agent}
            onChange={(next) => onFilters({ agent: next, archived })}
            options={[
              { value: "", label: t.everyAgent },
              ...agents.map((each) => ({ value: each.id, label: each.name })),
            ]}
          />
          {(archived || data.archived > 0) && (
            <MoreMenu
              toolbar
              label={t.moreOptions}
              items={[
                {
                  label: t.showArchivedConversations,
                  checked: archived,
                  disabledReason: typed.trim() === "" ? undefined : t.clearSearchToShowArchived,
                  onSelect: () => onFilters({ agent, archived: !archived }),
                },
              ]}
            />
          )}
          <TimelineRange range={range} onChange={setRange} historical={located !== null} />
          <ToolbarLibrary project={project} label={projectLabel} opened={opened} />
        </div>
      </BoardToolbar>
      <TimelineHistory
        window={located === null ? null : window}
        onReset={() => {
          searchField.current?.focus();
          setLocated(null);
        }}
      />
      {(project === null || project.id === pendingProjectId) && <GroupingNotices />}
      {problems.length > 0 && <BoardProblems problems={problems} />}
      <div className="board-body">
        <div className="board-tree" ref={list} style={opened === undefined ? undefined : { width }}>
          {hasChat && (
            <BoardReturnToChat
              source={boardLibrarySource(project, projectLabel)}
              opened={opened}
              onReturn={() => setChatLayout("auto")}
            />
          )}
          {tree}
        </div>
        {opened !== undefined && (
          <>
            <Splitter list={list} width={width} onResize={setWidth} />
            <BoardDetailPane
              librarySource={boardLibrarySource(project, projectLabel)}
              opened={opened}
              searchTerm={typed.trim() === query ? query : null}
              data={data}
              projects={projects}
              chatLayout={chatLayout}
              setChatLayout={setChatLayout}
              focusRuntime={focusRuntime}
              setFocusRuntime={setFocusRuntime}
              projectLabel={projectLabel}
              open={open}
              openPane={openPane}
              show={show}
              showConversation={showConversation}
            />
          </>
        )}
      </div>
    </div>
  );
}

function searchedConversation({ session, source }: Conversation): Extract<Opened, { kind: "conversation" }> {
  return {
    kind: "conversation",
    agent: session.agent,
    sessionId: session.session_id,
    source: searchPromptSource(source),
  };
}

/** The board's failed reads, each with its retry and the failing system's own words. */
function BoardProblems({ problems }: { problems: ReturnType<typeof boardProblems> }) {
  const t = useMessages(messages);
  return (
    <div className="board-problems" role="alert">
      {problems.map((problem) => (
        <Fragment key={problem.text}>
          <ProblemText
            detail={errorDetail(problem.error)}
            action={<Button onClick={problem.retry}>{t.retry}</Button>}
          >
            {problem.text}
          </ProblemText>
        </Fragment>
      ))}
    </div>
  );
}

/** Keep readable results visible when an independent read fails. */
function boardProblems(
  data: ReturnType<typeof useBoardData>,
  t: typeof messages.zh,
  locale: import("../../../lib/i18n").Locale,
  query: string,
) {
  return [
    data.activity.isError && {
      text: failureSentence(t.cannotReadActivity, data.activity.error, locale),
      error: data.activity.error,
      retry: () => data.activity.refetch(),
    },
    data.artifactsFailed && {
      text: failureSentence(t.cannotReadArtifacts, data.artifacts.error, locale),
      error: data.artifacts.error,
      retry: () => data.artifacts.refetch(),
    },
    // A search that found something keeps it on the list when reading it again fails.
    query !== "" &&
      data.search.isError &&
      data.search.data !== undefined && {
        text: failureSentence(t.cannotRefreshSearch, data.search.error, locale),
        error: data.search.error,
        retry: () => data.search.refetch(),
      },
  ].filter((problem) => problem !== false);
}

/**
 * Today's timeline reaches back to the earliest activity of today: a stretch that began yesterday
 * counts from midnight, one that ended before it not at all.
 */
function earliestToday(conversations: Conversation[], today: number): number {
  return Math.min(
    ...conversations.flatMap((each) =>
      each.spans.flatMap((span) =>
        span.end === null || span.end < today ? [] : [Math.max(span.start ?? today, today)],
      ),
    ),
  );
}

function boardReading(data: ReturnType<typeof useBoardData>, t: typeof messages.zh) {
  return {
    artifacts: data.readingArtifacts
      ? t.readingArtifactCounts
      : data.artifacts.data === undefined
        ? ""
        : undefined,
    activity: data.activity.isPending ? t.readingTimeline : data.activity.data === undefined ? "" : undefined,
  };
}

function BoardToolbar({ children }: { children: ReactNode }) {
  return (
    <div className="board-toolbar">
      <WindowDragRegion size="toolbar" />
      {children}
    </div>
  );
}

function BoardReturnToChat({
  source,
  opened,
  onReturn,
}: {
  source: ReturnType<typeof boardLibrarySource>;
  opened: Opened | undefined;
  onReturn: () => void;
}) {
  const t = useMessages(messages);
  return (
    <div className="board-return-to-chat">
      <WindowDragRegion size="compact" />
      <Button small variant="ghost" onClick={onReturn}>
        {t.returnToChat}
      </Button>
      <LibraryEntry source={source} conversation={opened?.kind === "conversation" ? opened : undefined} />
    </div>
  );
}

function AllProjectsHeading({
  data,
  projects,
}: {
  data: ReturnType<typeof useBoardData>;
  projects: Project[];
}) {
  const t = useMessages(messages);
  const total = data.sessions.data === undefined ? undefined : data.total;
  const projectCount = projects.filter(isConfirmedProject).length;
  return (
    <>
      <h1 id="project-title" className="board-title">
        {t.allProjects}
      </h1>
      {total !== undefined && <span className="board-total">{t.total(total, projectCount)}</span>}
    </>
  );
}

function ToolbarLibrary({
  project,
  label,
  opened,
}: {
  project: Project | null;
  label: (project: Project) => string;
  opened: Opened | undefined;
}) {
  if (project !== null && project.id !== pendingProjectId) return null;
  return (
    <LibraryEntry
      source={boardLibrarySource(project, label)}
      conversation={opened?.kind === "conversation" ? opened : undefined}
    />
  );
}

function boardLibrarySource(project: Project | null, label: (project: Project) => string) {
  return project === null
    ? ({ kind: "projects" } as const)
    : ({ kind: "project", project: project.id, label: label(project) } as const);
}
