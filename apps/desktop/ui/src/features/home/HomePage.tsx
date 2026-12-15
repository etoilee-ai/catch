import { WindowDragRegion } from "../../shared/WindowDragRegion";
import { useQuery } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";

import {
  errorDetail,
  isConfirmedProject,
  failureSentence,
  useApi,
  type AgentActivity,
  type Project,
  type ProjectActivity,
  type ProjectPurpose,
} from "../../api";
import { formatLastActivity } from "../../lib/format";
import { useLocale, useMessages } from "../../lib/i18n";
import { syncStateQuery } from "../../queries/app";
import { artifactsQuery } from "../../queries/artifacts";
import { projectActivityQuery, projectsQuery } from "../../queries/projects";
import { useNow } from "../../lib/now";
import { useAgents } from "../../widgets/agents";
import { Button } from "../../shared/Button";
import { HomeActions } from "./HomeActions";
import { firstRunViews } from "../../widgets/FirstRun";
import { useProjectPurposes } from "./useProjectPurposes";
import { GroupingNotices } from "../../widgets/GroupingNotices";
import { FolderItem } from "./FolderItem";
import { HomeTitleRow } from "./HomeTitleRow";
import { useFirstSentence } from "../../shared/firstSentence";
import { ProjectSquare } from "../../shared/marks";
import { NoProjects } from "../../widgets/NoProjects";
import type { Place } from "../../shared/places";
import { useProjectLabel } from "../../shared/projectLabels";
import { SegmentedControl } from "../../shared/SegmentedControl";
import { SkeletonBlock, SkeletonRows } from "../../shared/states";
import { ProblemText } from "../../widgets/ProblemText";
import { SyncFailureContext, syncRunning, type SyncFailureInfo } from "../../widgets/SyncFailure";
import { ActivityChart } from "./ActivityChart";
import { ActivityRow, ActivityRows } from "./ActivityRow";
import { activityScale } from "./activity";
import { Attention } from "./Attention";
import { messages } from "./messages";
import { formatToday, RANGES, readRange, saveRange, spansOf, type Range } from "./spans";
import "./HomePage.css";
import { useReadState } from "../../widgets/readState";
import { useReadView } from "../../widgets/ReadView";

function useActivity(range: Range, now: Date) {
  const api = useApi();
  const { starts, end } = spansOf(range, now);
  return {
    starts,
    end,
    query: useQuery(projectActivityQuery(api, range, starts, end)),
  };
}

/** What a project row says under the name: what the project is for, in the user's words or found. */
function purposeText(
  purpose: ProjectPurpose | null | undefined,
  sentenceOf: (text: string) => string,
): string {
  if (purpose == null) return "";
  return purpose.source === "first_prompt" ? sentenceOf(purpose.text) : purpose.text;
}

function todaySummary(rows: readonly Project[], activity: readonly ProjectActivity[] | undefined) {
  const byProject = new Map(activity?.map(({ project_id, agents }) => [project_id, agents]));
  let projects = 0;
  let conversations = 0;
  for (const project of rows) {
    const agents = byProject.get(project.id);
    const count = agents?.reduce((sum, agent) => sum + (agent.by_span.at(-1) ?? 0), 0) ?? 0;
    conversations += count;
    if (count > 0 && isConfirmedProject(project)) projects++;
  }
  return { projects, conversations };
}

function latestActivity(projects: Project[]): number | null {
  let latest: number | null = null;
  for (const { last_activity } of projects) {
    if (last_activity !== null && (latest === null || last_activity > latest)) latest = last_activity;
  }
  return latest;
}

function conversationCount(activity: AgentActivity[] | undefined) {
  return activity?.reduce((sum, agent) => sum + agent.in_spans, 0) ?? 0;
}

/**
 * The page's frame, the same in every state so 要处理 keeps what it shows as the content around it
 * changes. Its sections defer to the sync recovery only when the page shows it.
 */
function HomeFrame({ recovery, children }: { recovery: SyncFailureInfo | null; children: ReactNode }) {
  return (
    <SyncFailureContext.Provider value={recovery}>
      <div className="home">
        <WindowDragRegion />
        <div className="home-content">{children}</div>
      </div>
    </SyncFailureContext.Provider>
  );
}

/** A part of the page that could not be read: why, the system's own words and a retry. */
function HomeProblem({ text, error, onRetry }: { text: string; error: unknown; onRetry: () => unknown }) {
  const t = useMessages(messages);
  const locale = useLocale();
  return (
    <ProblemText
      className="home-problem"
      role="alert"
      detail={errorDetail(error)}
      action={<Button onClick={() => onRetry()}>{t.retry}</Button>}
    >
      {failureSentence(text, error, locale)}
    </ProblemText>
  );
}

/**
 * The page Catch opens on (the design's 首页): today's date and how many conversations today had,
 * then every project in a compact table with its activity over the last days, weeks or months, so
 * all projects can be scanned at once. A row opens its project.
 */
export function HomePage({
  syncFailure,
  open,
}: {
  syncFailure: SyncFailureInfo | null;
  open: (place: Place) => void;
}) {
  const api = useApi();
  const t = useMessages(messages);
  const locale = useLocale();
  const sentenceOf = useFirstSentence();
  const now = useNow();
  const [range, setRange] = useState(readRange);
  const projects = useQuery(projectsQuery(api));
  const sync = useQuery(syncStateQuery(api)).data;
  const agentsRead = useAgents();
  const agents = agentsRead.data ?? [];
  const today = useActivity("day", now);
  const chart = useActivity(range, now);
  const artifacts = useQuery(artifactsQuery(api, null));
  const rows = projects.data ?? [];
  const projectLabel = useProjectLabel(rows);
  const found = useProjectPurposes(rows);
  const view = useReadView(projects, {
    title: t.cannotReadProjects,
    reading: <SkeletonRows count={4} label={t.readingProjects} />,
    ...firstRunViews(sync),
    syncFailure,
  });
  const artifactsRead = useReadState(artifacts);

  // 要处理 does not depend on the project table: an agent waiting in a hidden project still shows
  // when every project is hidden or the table cannot be read. Its key keeps it, and what it shows,
  // as the table's state changes what stands around it.
  const attentionProps = { projects: rows, projectLabel, now, open };
  const page = (content: ReactNode, recovery: SyncFailureInfo | null = null) => (
    <HomeFrame recovery={recovery}>
      <Attention key="attention" {...attentionProps} />
      <GroupingNotices />
      {content}
    </HomeFrame>
  );
  if (!view.ready) return page(view.shown, view.recovery);
  if (rows.length === 0) return page(<NoProjects />);

  const projectActivity = chart.query.data;
  // Each agent draws its own cells, so the chart is unknown until the agents are read too.
  const chartRead = {
    data: agentsRead.data === undefined ? undefined : chart.query.data,
    isError: chart.query.isError || (agentsRead.isError && agentsRead.data === undefined),
  };
  const chartProps = { range, starts: chart.starts, agents, ...unknownActivity(chartRead, t) };
  const activityByProject = new Map(projectActivity?.map((project) => [project.project_id, project.agents]));
  const max = activityScale(range, projectActivity, chart.starts.length);
  const from = chart.starts[0] ?? 0;
  const artifactCounts = artifacts.data?.reduce((counts, artifact) => {
    const { project_id, written_at } = artifact;
    if (written_at !== null && written_at >= from && written_at < chart.end) {
      counts.set(project_id, (counts.get(project_id) ?? 0) + 1);
    }
    return counts;
  }, new Map<string, number>());
  const projectRow = (project: Project) => {
    const unclassified = project.id === "";
    const description = unclassified
      ? t.unclassifiedPurpose
      : (project.purpose ?? purposeText(found.data?.get(project.id), sentenceOf));
    const activity = activityByProject.get(project.id);
    const written = artifactCounts && (artifactCounts.get(project.id) ?? 0);
    return (
      <FolderItem key={project.id} projectId={project.id}>
        <ActivityRow
          chart={chartProps}
          className="home-row"
          data-unclassified={unclassified || undefined}
          title={isConfirmedProject(project) ? project.id : undefined}
          onClick={() => open({ page: "projects", projectId: project.id, fromList: true })}
        >
          <span className="home-project">
            <span className="home-project-name">
              <ProjectSquare color={project.color} />
              <span className="home-name">{projectLabel(project)}</span>
            </span>
            {description !== "" && <span className="home-purpose">{description}</span>}
          </span>
          <ActivityChart {...chartProps} activity={activity} max={max} />
          <span className="home-number home-count">
            <span className="visually-hidden">{t.conversationsColumn}</span>
            {activity && conversationCount(activity)}
          </span>
          <span className="home-number home-count">
            <span className="visually-hidden">{t.artifactsColumn}</span>
            {written ?? ""}
          </span>
          <span className="home-number home-last">
            <span className="visually-hidden">{t.lastColumn}</span>
            {formatLastActivity(project.last_activity, locale, now)}
          </span>
        </ActivityRow>
      </FolderItem>
    );
  };

  return (
    <HomeFrame recovery={null}>
      <HomeHeading
        now={now}
        todayRead={today.query}
        today={todaySummary(rows, today.query.data)}
        lastActive={latestActivity(rows)}
        failureExplainedBelow={range === "day"}
      />

      <Attention key="attention" {...attentionProps} />
      <GroupingNotices />

      <section className="home-projects" aria-labelledby="home-projects-title">
        <RangeHeader
          range={range}
          setRange={setRange}
          rows={rows}
          activityByProject={chartRead.data && activityByProject}
          artifactCounts={artifactCounts}
        />
        {chart.query.isError && projectActivity === undefined && (
          <HomeProblem text={t.cannotReadActivity} error={chart.query.error} onRetry={chart.query.refetch} />
        )}
        {artifactsRead.kind === "failed" && (
          <HomeProblem
            text={t.cannotCountArtifacts}
            error={artifactsRead.error}
            onRetry={artifacts.refetch}
          />
        )}
        <div className="home-table">
          <div className="home-table-head" aria-hidden="true">
            <span>{t.projectColumn}</span>
            <span className="home-activity-label">{t.activityColumn}</span>
            <span className="home-number">{t.conversationsColumn}</span>
            <span className="home-number">{t.artifactsColumn}</span>
            <span className="home-number">{t.lastColumn}</span>
          </div>
          <ActivityRows className="home-rows" aria-label={t.projects}>
            {rows.filter((project) => project.id !== "").map(projectRow)}
            {rows.filter((project) => project.id === "").map(projectRow)}
          </ActivityRows>
        </div>
      </section>
    </HomeFrame>
  );
}

/** Until the range is read nothing is known about it, which must not look like a quiet range. */
function unknownActivity(
  query: { data?: unknown; isError: boolean },
  t: { activityUnknown: string; readingActivity: string },
) {
  return {
    unknown: query.data !== undefined ? undefined : query.isError ? t.activityUnknown : t.readingActivity,
    failed: query.isError,
  };
}

/**
 * The date and today's headline. Until today's conversations are read, and while none is read until
 * they are read after a running sync, the headline holds its place; a failed read says why with a
 * retry, unless the chart below shares the read and already does.
 */
function HomeHeading({
  now,
  todayRead,
  today,
  lastActive,
  failureExplainedBelow,
}: {
  now: Date;
  todayRead: {
    data?: unknown;
    isError: boolean;
    isFetching: boolean;
    error: unknown;
    refetch: () => Promise<unknown>;
  };
  /** Today's conversations read so far and how many projects they are in. */
  today: { projects: number; conversations: number };
  lastActive: number | null;
  failureExplainedBelow: boolean;
}) {
  const t = useMessages(messages);
  const locale = useLocale();
  const sync = useQuery(syncStateQuery(useApi()));
  const syncing = sync.isPending || syncRunning(sync.data);
  // Files a running sync has not read yet may hold conversations of today, so the heading says
  // there are none only once that sync has finished and today's conversations were read after it:
  // its end and what it wrote are announced together, and its state answers first.
  const [waiting, setWaiting] = useState(syncing);
  if (waiting !== syncing && (syncing || !todayRead.isFetching)) setWaiting(syncing);
  const read = todayRead.data !== undefined && (today.conversations > 0 || !waiting);
  const headline = today.conversations > 0 ? t.headline(today.projects, today.conversations) : t.noneToday;
  const lastStop = today.conversations === 0 ? lastActive : null;
  return (
    <header>
      <p className="home-date">{formatToday(now, locale)}</p>
      <HomeTitleRow
        actions={today.conversations > 0 && <HomeActions />}
        // What a failed sync did not read may hold today's conversations, whatever the count says.
        failed={read && sync.data?.state === "failed" ? sync.data : null}
        title={
          <h1 className="home-title" aria-busy={!read && !todayRead.isError}>
            {read
              ? headline
              : !todayRead.isError && <SkeletonBlock shape="line" className="home-title-skeleton" />}
          </h1>
        }
      >
        {!read && todayRead.isError && !failureExplainedBelow && (
          <HomeProblem text={t.cannotReadToday} error={todayRead.error} onRetry={todayRead.refetch} />
        )}
        {read && lastStop !== null && (
          <p className="home-subline">{t.lastStop(formatLastActivity(lastStop, locale, now))}</p>
        )}
      </HomeTitleRow>
    </header>
  );
}

function RangeHeader({
  range,
  setRange,
  rows,
  activityByProject,
  artifactCounts,
}: {
  range: Range;
  setRange: (range: Range) => void;
  rows: Project[];
  activityByProject: Map<string, AgentActivity[]> | undefined;
  artifactCounts: Map<string, number> | undefined;
}) {
  const t = useMessages(messages);
  return (
    <div className="home-section-head">
      <div className="home-range">
        <h2 id="home-projects-title" className="home-section-title">
          {t.projectActivity}
        </h2>
        {activityByProject && artifactCounts && (
          <span className="home-range-summary">
            {t.summary(
              t.span(range),
              rows.reduce((n, row) => n + conversationCount(activityByProject.get(row.id)), 0),
              rows.reduce((n, row) => n + (artifactCounts.get(row.id) ?? 0), 0),
            )}
          </span>
        )}
      </div>
      <SegmentedControl
        size="wide"
        label={t.range}
        options={RANGES.map((value) => ({ value, label: t.span(value) }))}
        value={range}
        onChange={(next) => {
          setRange(next);
          saveRange(next);
        }}
      />
    </div>
  );
}
