import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";

import {
  isConfirmedProject,
  pendingProjectId,
  isProjectNotListed,
  useApi,
  errorDetail,
  failureSentence,
} from "../../api";
import type { Project, ProjectChanges } from "../../api";
import { useLocale, useMessages } from "../../lib/i18n";
import { writeAndWaitForReads } from "../../queries/changes";
import { isWindows } from "../../lib/platform";
import { placedSessionsQuery, projectChangesQuery, projectKeys, projectsQuery } from "../../queries/projects";
import { Button } from "../../shared/Button";
import { AgentDot, ProjectSquare } from "../../shared/marks";
import { MoreMenu } from "../../shared/MoreMenu";
import { useShortPath } from "../../widgets/paths";
import { SkeletonRows } from "../../shared/states";
import { ProblemText } from "../../widgets/ProblemText";
import { HiddenProjects } from "./HiddenProjects";
import { MergedProjects } from "./MergedProjects";
import { MergeProject } from "./MergeProject";
import { PlacedByHand, UnclassifiedRow } from "./Placement";
import { ProjectEditor } from "./ProjectEditor";
import { projectMessages as messages } from "./projectMessages";
import { FolderHint, useFolderAccess } from "../../widgets/FolderAccess";
import { useReadState } from "../../widgets/readState";
import { AfterSync } from "../../widgets/SyncFailure";
import { useReadView } from "../../widgets/ReadView";
import { SettingsProblem } from "./SettingsProblem";

/**
 * 项目 in settings (PRD FR-20): Catch groups conversations by directory, but a directory is not
 * always a project, so here the user renames and recolors a project, merges two directories, stops
 * showing one and puts unclassified conversations into a project; each of these can be undone here.
 */
export function ProjectsCard() {
  const api = useApi();
  const t = useMessages(messages);
  const ids = useId();
  const projects = useQuery(projectsQuery(api));
  // One read for every row's undo, however many projects there are.
  const changes = useQuery(projectChangesQuery(api));
  const changesRead = useReadState(changes);
  const heading = (
    <div className="settings-heading">
      <h2 id={`${ids}-projects`} className="settings-subtitle">
        {t.projects}
      </h2>
      <span className="settings-heading-note">{t.projectsHint}</span>
    </div>
  );
  const view = useReadView(projects, {
    title: t.cannotReadProjects,
    reading: <SkeletonRows count={3} label={t.readingProjects} />,
  });
  if (!view.ready) {
    return (
      <section>
        {heading}
        {view.shown}
        {view.failed && <HiddenProjects />}
      </section>
    );
  }
  const own = view.data.filter(isConfirmedProject);
  const pending = view.data.find((project) => project.id === pendingProjectId);
  const unclassified = view.data.find((project) => project.id === "");
  return (
    <section aria-labelledby={`${ids}-projects`}>
      {heading}
      {/* A failed refresh keeps the rows last read, so say they may be out of date and why. */}
      {projects.isError && (
        <SettingsProblem read failed={t.cannotRefreshProjects} error={projects.error}>
          <Button onClick={() => projects.refetch()} pending={projects.isFetching}>
            {t.retry}
          </Button>
        </SettingsProblem>
      )}
      {/* Without them the rows still show; only what can be undone is missing, so say why. */}
      {changesRead.kind === "failed" && (
        <SettingsProblem read failed={t.cannotReadChanges} error={changesRead.error}>
          <Button onClick={() => changes.refetch()} pending={changes.isFetching}>
            {t.retry}
          </Button>
        </SettingsProblem>
      )}
      <ul className="settings-card" aria-labelledby={`${ids}-projects`}>
        {own.map((project) => (
          <ProjectRow
            key={project.id}
            project={project}
            projects={own}
            changes={changes.data?.find((each) => each.project_id === project.id)}
          />
        ))}
        {pending !== undefined && <UnclassifiedRow count={pending.session_count} projects={own} pending />}
        <UnclassifiedRow count={unclassified?.session_count ?? 0} projects={own} />
      </ul>
      <HiddenProjects />
    </section>
  );
}

/** What opens under a project's row; one at a time. */
type Panel = "edit" | "merge" | "hide" | "merged" | "placed" | null;

function ProjectRow({
  project,
  projects,
  changes,
}: {
  project: Project;
  projects: Project[];
  /** What was merged into it or placed in it by hand; nothing for most projects. */
  changes: ProjectChanges | undefined;
}) {
  const api = useApi();
  const t = useMessages(messages);
  const locale = useLocale();
  const shortPath = useShortPath();
  const access = useFolderAccess().unread(project.id);
  const [panel, setPanel] = useState<Panel>(null);
  // Which conversations were placed here is read only once the user asks to see them.
  const placed = useQuery({ ...placedSessionsQuery(api, project.id), enabled: panel === "placed" });
  const placedRead = useReadState(placed);
  const queryClient = useQueryClient();
  const reveal = useMutation({
    mutationFn: () => api.revealProject(project.id),
    // Merged, excluded or forgotten since the list was read: reading it again drops the row.
    onError: (error) => {
      if (isProjectNotListed(error)) void queryClient.invalidateQueries({ queryKey: projectKeys.list });
    },
  });
  const mergedIn = changes?.merged ?? [];
  const placedCount = changes?.placed_by_hand ?? 0;
  // An undo list closes with its toggle once nothing is left in it to undo, and stays closed when
  // something is merged or placed here again.
  if ((panel === "merged" && mergedIn.length === 0) || (panel === "placed" && placedCount === 0)) {
    setPanel(null);
  }
  const toggle = (next: Panel) => setPanel(panel === next ? null : next);
  const close = () => setPanel(null);
  return (
    <li>
      <div className="settings-row">
        <ProjectSquare color={project.color} />
        <div className="settings-row-main">
          <span className="settings-row-name">{project.name}</span>
          {/* Names default to the directory's, so the paths say which project this is. */}
          <code className="settings-path">
            {[project.id, ...mergedIn.map((each) => each.id)].map(shortPath).join("  ·  ")}
          </code>
          {access !== undefined && (
            // Divs: a failed step's 「详情」 opens a block below its sentence.
            <div className="settings-row-folder">
              <FolderHint access={access} />
            </div>
          )}
        </div>
        {mergedIn.length > 0 && (
          <button
            type="button"
            className="settings-link"
            aria-expanded={panel === "merged"}
            onClick={() => toggle("merged")}
          >
            {t.mergedDirs(mergedIn.length + 1)}
          </button>
        )}
        {placedCount > 0 && (
          <button
            type="button"
            className="settings-link"
            aria-expanded={panel === "placed"}
            onClick={() => toggle("placed")}
          >
            {t.placedByHand(placedCount)}
          </button>
        )}
        <span className="settings-agents">
          {project.agents.map((agent) => (
            <AgentDot key={agent} agent={agent} />
          ))}
        </span>
        <MoreMenu
          label={t.more(project.name)}
          items={[
            { label: t.renameAndColor, onSelect: () => setPanel("edit") },
            ...(projects.length > 1 ? [{ label: t.mergeAnother, onSelect: () => setPanel("merge") }] : []),
            { label: isWindows ? t.revealExplorer : t.revealFinder, onSelect: () => reveal.mutate() },
            "divider",
            { label: t.hide, onSelect: () => setPanel("hide"), quiet: true },
          ]}
        />
      </div>
      {reveal.isError && (
        <div className="settings-panel">
          <ProblemText
            className="settings-problem"
            role="alert"
            detail={isProjectNotListed(reveal.error) ? null : errorDetail(reveal.error)}
          >
            {isProjectNotListed(reveal.error)
              ? t.projectGone(shortPath(project.id))
              : failureSentence(t.cannotReveal, reveal.error, locale)}
          </ProblemText>
        </div>
      )}
      {panel !== null && (
        <div className="settings-panel">
          {panel === "edit" && <ProjectEditor project={project} onClose={close} />}
          {panel === "merge" && <MergeProject project={project} projects={projects} onDone={close} />}
          {panel === "hide" && <HideProject project={project} onCancel={close} />}
          {panel === "merged" && <MergedProjects project={project} merged={mergedIn} />}
          {panel === "placed" &&
            (placedRead.kind === "ready" ? (
              <PlacedByHand project={project} sessions={placedRead.data} />
            ) : placedRead.kind === "failed" ? (
              <SettingsProblem read failed={t.cannotReadPlaced} error={placedRead.error}>
                <Button small onClick={() => placed.refetch()} pending={placed.isFetching}>
                  {t.retry}
                </Button>
              </SettingsProblem>
            ) : placedRead.kind === "after-sync" ? (
              <AfterSync />
            ) : (
              <SkeletonRows count={placedCount} label={t.readingPlaced} />
            ))}
        </div>
      )}
    </li>
  );
}

/** 不再显示这个项目, after saying where it disappears from and how to show it again. */
function HideProject({ project, onCancel }: { project: Project; onCancel: () => void }) {
  const api = useApi();
  const client = useQueryClient();
  const t = useMessages(messages);
  const shortPath = useShortPath();
  const ids = useId();
  const hide = useMutation({
    mutationFn: () =>
      writeAndWaitForReads(client, (receipt) =>
        api.changeProject(project.id, [{ kind: "hidden", value: true }], receipt),
      ),
  });
  const busy = hide.isPending;
  return (
    <div
      className="confirm"
      role="alertdialog"
      aria-labelledby={`${ids}-hide-title`}
      aria-describedby={`${ids}-hide-path ${ids}-hide-body`}
    >
      <p id={`${ids}-hide-title`} className="confirm-title">
        {t.hideTitle(project.name)}
      </p>
      <p id={`${ids}-hide-path`} className="confirm-body">
        {shortPath(project.id)}
      </p>
      <p id={`${ids}-hide-body`} className="confirm-body">
        {t.hideBody}
      </p>
      {hide.isError && <SettingsProblem failed={t.cannotHide} error={hide.error} />}
      <div className="settings-actions">
        <Button variant="ghost" onClick={onCancel} disabled={busy}>
          {t.cancel}
        </Button>
        <Button variant="tonal" onClick={() => hide.mutate()} pending={busy}>
          {t.confirmHide}
        </Button>
      </div>
    </div>
  );
}
