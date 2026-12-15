import { isConfirmedProject, pendingProjectId, errorDetail, failureSentence } from "../../api";
import { useProjectLabel } from "../../shared/projectLabels";
import { FirstMarkdown } from "../../widgets/MarkdownLibrary";
import { useIsMutating, useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";

import { type Project, readProblemDetail, unreadText, useApi } from "../../api";
import { formatLastActivity } from "../../lib/format";
import { useLocale, useMessages } from "../../lib/i18n";
import { appKeys, markdownGenerationQuery, syncStateQuery } from "../../queries/app";
import { projectsQuery, projectTotalsQuery } from "../../queries/projects";
import { latestSessionQuery } from "../../queries/sessions";
import { telemetrySettingsQuery } from "../../queries/telemetry";
import { useNow } from "../../lib/now";
import { useAgents } from "../../widgets/agents";
import { BrandMark } from "../../shared/brand";
import { Button } from "../../shared/Button";
import { firstRunViews } from "../../widgets/FirstRun";
import { Icon } from "../../shared/Icon";
import { useConversationTitle } from "../../shared/firstSentence";
import { conversationPlace, type Place } from "../../shared/places";
import { SourceRecovery } from "../../widgets/SourceSetup";
import { AgentDot, ProjectSquare } from "../../shared/marks";
import { NoProjects } from "../../widgets/NoProjects";
import { SkeletonRows } from "../../shared/states";
import { ProblemText } from "../../widgets/ProblemText";
import { SyncFailure, SyncFailureContext, type SyncFailureInfo } from "../../widgets/SyncFailure";
import { BackgroundArchiveSettings } from "../../widgets/BackgroundArchiveSettings";
import { messages } from "./messages";
import "./Onboarding.css";
import { useReadState } from "../../widgets/readState";
import { useReadView } from "../../widgets/ReadView";

/** The projects found so far, each with its conversations per Agent and when it was last active. */
function Found({
  saving,
  projects,
  importing,
  sourceProblem,
  onEnter,
}: {
  projects: Project[];
  saving: boolean;
  importing?: { done: number; total: number };
  sourceProblem: { reason: string; detail: string | null } | null;
  onEnter: (place: Place) => void;
}) {
  const api = useApi();
  const t = useMessages(messages);
  const locale = useLocale();
  const agents = useAgents().data ?? [];
  const now = useNow();
  const titleOf = useConversationTitle();
  const latest = useQuery(latestSessionQuery(api)).data?.sessions[0];
  // Only how many conversations each project holds, which the list shows per Agent.
  const totals = useQuery(projectTotalsQuery(api, now.getTime()));
  const totalsRead = useReadState(totals);
  const label = useProjectLabel(projects);
  const named = projects.filter(isConfirmedProject);
  // Unclassified conversations are listed like a project, after every project.
  const listed = [
    ...named,
    ...projects.filter((project) => project.id === "" || project.id === pendingProjectId),
  ];
  return (
    <>
      <h1 className="onboarding-title">
        {named.length > 0 ? (
          <>
            {t.found}
            <span className="onboarding-count">{t.projects(named.length)}</span>
          </>
        ) : (
          t.foundConversations
        )}
      </h1>
      <p className="onboarding-hint">{t.hint}</p>
      {sourceProblem !== null && <SourceRecovery {...sourceProblem} hasProjects />}
      {totalsRead.kind === "failed" && (
        <ProblemText
          className="onboarding-problem"
          role="alert"
          detail={errorDetail(totalsRead.error)}
          action={<Button onClick={() => totals.refetch()}>{t.retry}</Button>}
        >
          {failureSentence(t.cannotCount, totalsRead.error, locale)}
        </ProblemText>
      )}
      <ul className="onboarding-projects" aria-label={t.foundList}>
        {listed.map((project) => {
          const counts = totals.data?.find((each) => each.project_id === project.id)?.agents ?? [];
          const recent = latest?.project_id === project.id ? latest : undefined;
          const title = (recent && titleOf(recent)) ?? t.untitled;
          return (
            <li
              key={project.id}
              className="onboarding-card onboarding-openable"
              data-recent={recent !== undefined}
            >
              <button
                className="onboarding-project-button"
                disabled={saving}
                type="button"
                title={project.id || undefined}
                onClick={() => onEnter({ page: "projects", projectId: project.id, fromList: true })}
              >
                <ProjectSquare color={project.color} large />
                <span className="onboarding-name">{label(project)}</span>
                <span className="onboarding-counts">
                  {agents.map((agent) => {
                    const count = counts.find((each) => each.agent === agent.id)?.conversations ?? 0;
                    if (count === 0) return null;
                    return (
                      <span key={agent.id} className="onboarding-agent">
                        <AgentDot agent={agent.id} small />
                        <span aria-hidden="true">{count}</span>
                        <span className="visually-hidden">{t.agentConversations(agent.name, count)}</span>
                      </span>
                    );
                  })}
                </span>
                <span className="onboarding-last">
                  {formatLastActivity(project.last_activity, locale, now)}
                </span>
                <span className="onboarding-chevron" aria-hidden="true">
                  ›
                </span>
              </button>
              {recent && (
                <button
                  className="onboarding-recent"
                  disabled={saving}
                  type="button"
                  onClick={() => onEnter(conversationPlace(recent))}
                >
                  <span>{t.recent}</span>
                  <strong title={title}>{title}</strong>
                  <span className="onboarding-chevron" aria-hidden="true">
                    ›
                  </span>
                </button>
              )}
            </li>
          );
        })}
        {/* What the first read has not reached yet may hold more projects, so it is a card of its own. */}
        {importing !== undefined && importing.total > 0 && (
          <li className="onboarding-card" data-reading>
            <ProjectSquare color={null} large />
            <span className="onboarding-name">{t.rest}</span>
            <span className="onboarding-reading">
              <span
                className="onboarding-bar"
                role="progressbar"
                aria-label={t.importProgress}
                aria-valuemin={0}
                aria-valuemax={importing.total}
                aria-valuenow={importing.done}
              >
                <span style={{ width: `${(importing.done / importing.total) * 100}%` }} />
              </span>
              {t.importing(importing.done, importing.total)}
            </span>
            <span className="onboarding-last" />
          </li>
        )}
      </ul>
    </>
  );
}

/**
 * What leaves this computer, as this build and the user's switches decide (ADR-0009): nothing, or
 * the anonymous reports that are on. Until the switches are read, only what is true either way.
 */
function PrivacyNote() {
  const api = useApi();
  const t = useMessages(messages);
  const settings = useQuery(telemetrySettingsQuery(api)).data;
  const generation = useQuery(markdownGenerationQuery(api)).data;
  if (settings === undefined) return t.keptHere;
  if (settings === null || (!settings.diagnostics && !settings.usage))
    return !generation || generation.kind === "paused" || generation.kind === "failed"
      ? t.keptHere
      : t.readOnly;
  if (!settings.usage) return t.reports(t.diagnostics);
  return t.reports(settings.diagnostics ? t.diagnosticsAndUsage : t.usage);
}

/**
 * The screen Catch shows until the user first enters it (the design's 首次启动): the projects the
 * first read found, each with its conversations per Agent, and the promise that Catch only reads.
 * Before anything is found it shows where Catch reads and how far it got, or what stands in the way.
 */
export function Onboarding({
  syncFailure,
  onEnter,
}: {
  syncFailure: SyncFailureInfo | null;
  onEnter: (place?: Place) => void;
}) {
  const api = useApi();
  const t = useMessages(messages);
  const locale = useLocale();
  const saving = useIsMutating({ mutationKey: appKeys.markdownGeneration }) > 0;
  const projects = useQuery(projectsQuery(api));
  const sync = useQuery(syncStateQuery(api)).data;
  const importing = sync?.state === "importing" ? sync : undefined;
  const view = useReadView(projects, {
    title: t.cannotRead,
    reading: <SkeletonRows count={3} label={t.reading} />,
    ...firstRunViews(sync),
    syncFailure,
  });
  let content: ReactNode;
  if (!view.ready) {
    content = view.shown;
  } else if (view.data.length === 0) {
    content = <NoProjects />;
  } else {
    content = (
      <Found
        projects={view.data}
        importing={importing}
        sourceProblem={
          sync?.state === "synced_with_errors"
            ? { reason: unreadText(sync.unread, locale), detail: readProblemDetail(sync.unread.problem) }
            : null
        }
        saving={saving}
        onEnter={onEnter}
      />
    );
  }
  return (
    <div className="onboarding">
      <div className="onboarding-column">
        <BrandMark size={44} />
        {/* Once the projects are read the sync's failure shows below them, and what the list reads defers to it. */}
        <SyncFailureContext.Provider value={view.ready ? syncFailure : view.recovery}>
          {content}
          {view.ready && <SyncFailure failure={syncFailure} layout="inline" />}
        </SyncFailureContext.Provider>
        <BackgroundArchiveSettings
          firstRun={{
            markdown: <FirstMarkdown />,
            saving,
            hint: t.source,
            note: (
              <span className="onboarding-note">
                <Icon size={13} stroke={1.8}>
                  <rect x="5" y="11" width="14" height="9" rx="2" />
                  <path d="M8 11V8a4 4 0 0 1 8 0v3" />
                </Icon>
                <PrivacyNote />
              </span>
            ),
            action: (
              <button type="button" disabled={saving} className="onboarding-enter" onClick={() => onEnter()}>
                {t.enter}
              </button>
            ),
          }}
        />
      </div>
    </div>
  );
}
