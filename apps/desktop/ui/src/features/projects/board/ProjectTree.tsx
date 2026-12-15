import { useMemo, type ReactNode } from "react";

import { MatchRows, MatchButton } from "./MatchButton";
import { ConversationRowName } from "./ConversationRowName";
import type { Artifact } from "../../../api";
import { useNow } from "../../../lib/now";
import { formatActivity } from "../../../lib/messageTime";
import { useLocale, useMessages } from "../../../lib/i18n";
import { useAgentName } from "../../../widgets/agents";
import { ArtifactPromptTooltip } from "../../../shared/ArtifactPromptTooltip";
import { artifactTitle, extension } from "../../../shared/files";
import { useConversationLabel } from "../../../shared/firstSentence";
import { Icon } from "../../../shared/Icon";
import { SkeletonBlock } from "../../../shared/states";
import { ProjectSquare } from "../../../shared/marks";
import { moveFocus } from "../../../shared/keyboard";
import { messages } from "../messages";
import { position, type TimeWindow } from "./timeline";
import { TimelineHeading, Lanes, Spans } from "./ProjectTimeline";
import { sessionKey, type Conversation, type Heading, type Row } from "./tree";
import "./ProjectTree.css";

/** Every row's button, in reading order: headings, conversations, artifacts and 「更多资料」. */
const ROW_BUTTONS = "button.tree-name, button.tree-more";

type TimelineNavigation = {
  key?: string;
  at?: number;
  locate: (conversation: Conversation, at: number) => void;
};

export type Selection = { kind: "conversation"; key: string } | { kind: "artifact"; path: string } | null;

/**
 * The projects page's list (the design's 「名称 / 最近 / 时间轴」): project headings, conversations
 * and the artifacts each wrote, and while nothing is open beside it, one shared timeline. A
 * conversation is drawn as a thin track from its first message to its last and a capsule for each
 * stretch with messages, in its agent's colour; an artifact as a dot when it was written.
 */
export function ProjectTree({
  rows,
  pending,
  window,
  now,
  selection,
  navigation,
  emptyQuery,
  projectLabel,
  onToggleProject,
  onToggleArtifacts,
  onOpenConversation,
  onOpenArtifact,
  footer,
  reading = {},
}: {
  rows: Row[];
  pending?: ReactNode;
  /** The timeline's window; `null` while a conversation or artifact is open beside the list. */
  window: TimeWindow | null;
  now: number;
  selection: Selection;
  navigation: TimelineNavigation;
  /** The search that found nothing, which the list says instead of rows. */
  emptyQuery: string | null;
  projectLabel: (project: Heading) => string;
  onToggleProject: (projectId: string) => void;
  onToggleArtifacts: (key: string) => void;
  onOpenConversation: (conversation: Conversation) => void;
  onOpenArtifact: (artifact: Artifact) => void;
  /** What follows the rows in the same scroll: more conversations, filters that hide some. */
  footer: ReactNode;
  /** What is still being read, said once for assistive technology; the rows show its shape. */
  reading?: Reading;
}) {
  const times = useMemo(
    () =>
      rows.map((row) =>
        row.kind === "project"
          ? row.last
          : row.kind === "artifact"
            ? row.artifact.written_at
            : row.conversation.session.updated_at,
      ),
    [rows],
  );
  const recentNow = useNow(times).getTime();
  const t = useMessages(messages);
  const timeZone = new Intl.DateTimeFormat().resolvedOptions().timeZone;
  const readingLabel = [reading.artifacts, reading.activity].filter(Boolean).join(t.listSeparator);
  return (
    <div className="tree" data-timeline={window !== null || undefined}>
      <div className="tree-head" aria-hidden="true">
        <span className="tree-name">{t.nameColumn}</span>
        <span className="tree-recent">{t.recentColumn}</span>
        {window !== null && <TimelineHeading window={window} now={now} reading={Boolean(reading.activity)} />}
      </div>
      <div className="tree-rows board-scroll">
        {readingLabel !== "" && (
          <span className="visually-hidden" role="status" aria-label={readingLabel}>
            {readingLabel}
          </span>
        )}
        {pending}
        {emptyQuery !== null ? (
          <p className="tree-empty">{t.notSaid(emptyQuery)}</p>
        ) : (
          // ↑ and ↓ walk the rows; Enter opens a conversation or artifact, or folds a project.
          <MatchRows>
            <ul
              aria-label={t.conversations}
              onKeyDown={(event) => moveFocus(event, ROW_BUTTONS, ".tree-row")}
            >
              {rows.map((row) => (
                <TreeRow
                  key={row.key}
                  row={row}
                  window={window}
                  now={recentNow}
                  selection={selection}
                  navigation={navigation}
                  timeZone={timeZone}
                  projectLabel={projectLabel}
                  onToggleProject={onToggleProject}
                  onToggleArtifacts={onToggleArtifacts}
                  onOpenConversation={onOpenConversation}
                  onOpenArtifact={onOpenArtifact}
                  reading={reading}
                />
              ))}
            </ul>
          </MatchRows>
        )}
        {footer}
      </div>
    </div>
  );
}

/** Read labels: undefined keeps results visible; an empty label hides unknown results without spinning. */
type Reading = { artifacts?: string; activity?: string };

/** A project's heading row: its name, counts and recency, with lanes but no bars of its own. */
function ProjectHeadingRow({
  row,
  window,
  now,
  projectLabel,
  onToggleProject,
  reading,
}: {
  row: Extract<Row, { kind: "project" }>;
  window: TimeWindow | null;
  now: number;
  projectLabel: (project: Heading) => string;
  onToggleProject: (projectId: string) => void;
  reading: Reading;
}) {
  const t = useMessages(messages);
  const locale = useLocale();
  const nowDate = new Date(now);
  return (
    <li className="tree-row" data-kind="project">
      <button
        type="button"
        className="tree-name"
        aria-expanded={!row.closed}
        title={row.project.id === "?" ? undefined : row.project.id || undefined}
        onClick={() => onToggleProject(row.project.id)}
      >
        <ProjectSquare color={row.project.color} />
        <span className="tree-project-name">{projectLabel(row.project)}</span>
        {reading.artifacts === undefined ? (
          <span className="tree-meta">{t.projectMeta(row.conversations, row.artifacts)}</span>
        ) : (
          <span className="tree-meta">
            {t.projectConversations(row.conversations)}
            {/* An empty label: the artifacts could not be read, which the board says above. */}
            {reading.artifacts !== "" && <SkeletonBlock shape="line" className="tree-meta-skeleton" />}
          </span>
        )}
        <Icon size={10} stroke={2.4}>
          <path d={row.closed ? "M9 6l6 6-6 6" : "M6 9l6 6 6-6"} />
        </Icon>
      </button>
      <span className="tree-recent">{formatActivity(row.last, locale, nowDate)}</span>
      {/* A project row is a heading: its lanes keep the bands going, with no bars of its own. */}
      {window !== null && (
        <span className="tree-timeline">
          <Lanes window={window} now={now} />
        </span>
      )}
    </li>
  );
}

function TreeRow({
  row,
  window,
  now,
  selection,
  navigation,
  timeZone,
  projectLabel,
  onToggleProject,
  onToggleArtifacts,
  onOpenConversation,
  onOpenArtifact,
  reading,
}: {
  row: Row;
  window: TimeWindow | null;
  now: number;
  selection: Selection;
  navigation: TimelineNavigation;
  timeZone: string;
  projectLabel: (project: Heading) => string;
  onToggleProject: (projectId: string) => void;
  onToggleArtifacts: (key: string) => void;
  onOpenConversation: (conversation: Conversation) => void;
  onOpenArtifact: (artifact: Artifact) => void;
  reading: Reading;
}) {
  const t = useMessages(messages);
  const locale = useLocale();
  const agentName = useAgentName();
  const labelOf = useConversationLabel();
  const nowDate = new Date(now);
  if (row.kind === "project") {
    return (
      <ProjectHeadingRow
        row={row}
        window={window}
        now={now}
        projectLabel={projectLabel}
        onToggleProject={onToggleProject}
        reading={reading}
      />
    );
  }
  if (row.kind === "conversation") {
    const { session, hits } = row.conversation;
    const selected = selection?.kind === "conversation" && selection.key === row.key;
    const { title, first } = labelOf(session);
    return (
      <li
        className="tree-row"
        data-kind="conversation"
        aria-current={selected || undefined}
        data-located={(window !== null && row.key === navigation.key) || undefined}
        data-agent={session.agent}
        data-grouping={session.grouping_issue == null ? undefined : true}
      >
        <MatchButton
          preview={row.conversation.preview}
          now={nowDate}
          title={first === null ? (title ?? undefined) : t.firstWords(first)}
          onClick={() => onOpenConversation(row.conversation)}
        >
          <ConversationRowName
            session={session}
            title={title}
            hits={hits}
            highlights={row.conversation.titleHighlights}
          />
        </MatchButton>
        <span className="tree-recent">{formatActivity(session.updated_at, locale, nowDate)}</span>
        {window !== null && (
          <span className="tree-timeline">
            <Lanes window={window} now={now} />
            {reading.activity === undefined && (
              <Spans
                conversation={row.conversation}
                title={title}
                timeZone={timeZone}
                window={window}
                agent={agentName(session.agent)}
                located={row.key === navigation.key ? (navigation.at ?? null) : null}
                onLocate={navigation.locate}
              />
            )}
          </span>
        )}
      </li>
    );
  }
  if (row.kind === "artifact")
    return (
      <ArtifactTreeRow
        row={row}
        window={window}
        now={now}
        selection={selection}
        onOpenArtifact={onOpenArtifact}
      />
    );
  return (
    <li className="tree-row" data-kind="more" data-end>
      <span className="tree-name">
        <span className="tree-branch" aria-hidden="true" />
        <button
          type="button"
          className="tree-more"
          onClick={() => onToggleArtifacts(sessionKey(row.conversation.session))}
        >
          {row.open ? t.foldArtifacts : t.moreArtifacts(row.hidden)}
        </button>
      </span>
      <span className="tree-recent" />
      {window !== null && (
        <span className="tree-timeline">
          <Lanes window={window} now={now} />
        </span>
      )}
    </li>
  );
}

/** A file's own row keeps its timestamp and preview action independent of conversation labels. */
function ArtifactTreeRow({
  row,
  window,
  now,
  selection,
  onOpenArtifact,
}: {
  row: Extract<Row, { kind: "artifact" }>;
  window: TimeWindow | null;
  now: number;
  selection: Selection;
  onOpenArtifact: (artifact: Artifact) => void;
}) {
  const t = useMessages(messages);
  const locale = useLocale();
  const nowDate = new Date(now);
  const { artifact } = row;
  const selected = selection?.kind === "artifact" && selection.path === artifact.path;
  const at = artifact.written_at;
  const writtenAt = at === null ? undefined : t.writtenAt(formatActivity(at, locale, nowDate));
  return (
    <li
      className="tree-row"
      data-kind="artifact"
      data-end={row.end || undefined}
      aria-current={selected || undefined}
    >
      <ArtifactPromptTooltip
        className="tree-artifact-anchor"
        prompt={artifact.prompt}
        color={row.color}
        writtenAt={writtenAt}
      >
        {(describedBy) => (
          <button
            type="button"
            className="tree-name"
            aria-describedby={describedBy}
            title={describedBy === undefined ? writtenAt : undefined}
            onClick={() => onOpenArtifact(artifact)}
          >
            <span className="tree-branch" aria-hidden="true" />
            <Icon size={13} stroke={1.6}>
              <path d="M6 3h8l4 4v14H6zM14 3v4h4" />
            </Icon>
            <span className="tree-artifact-name">{artifactTitle(artifact)}</span>
            <span className="tree-kind">{extension(artifact.path, artifact.kind)}</span>
          </button>
        )}
      </ArtifactPromptTooltip>
      <span className="tree-recent" />
      {window !== null && (
        <span className="tree-timeline">
          <Lanes window={window} now={now} />
          {at !== null && at >= window.start && at < window.end && (
            <span className="timeline-dot" style={{ left: `${position(window, at)}%` }} />
          )}
        </span>
      )}
    </li>
  );
}
