import { WindowDragRegion } from "../../shared/WindowDragRegion";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState, type ReactNode } from "react";

import { isNoDataYet, isSourcesUnread, useApi } from "../../api";
import { useMessages } from "../../lib/i18n";
import { syncStateQuery } from "../../queries/app";
import { hiddenProjectsQuery, projectsQuery } from "../../queries/projects";
import { Button } from "../../shared/Button";
import type { Place } from "../../shared/places";
import { EmptyState, SkeletonRows } from "../../shared/states";
import { FirstRun } from "../../widgets/FirstRun";
import { failedWithSync, SyncFailure, type SyncFailureInfo } from "../../widgets/SyncFailure";
import { ProjectsBoard } from "./board/ProjectsBoard";
import { messages } from "./messages";
import { NoConversations } from "./NoConversations";
import "./ProjectsPage.css";
import { ReadError } from "../../widgets/ReadError";
import { useReadState } from "../../widgets/readState";
import { LibraryEntry } from "../../widgets/LibraryEntry";

/**
 * `place` is what the rail or another page chose to show: one project (`""`: unclassified
 * conversations) or, without one, every project.
 */
export function ProjectsPage({
  syncFailure,
  place,
  open,
}: {
  syncFailure: SyncFailureInfo | null;
  place: Place | null;
  open: (place: Place) => void;
}) {
  const api = useApi();
  const t = useMessages(messages);
  const projects = useQuery(projectsQuery(api));
  const hidden = useQuery(hiddenProjectsQuery(api));
  const hiddenRead = useReadState(hidden);
  const sync = useQuery(syncStateQuery(api)).data;
  const chosen = place?.page === "projects" ? place.projectId : null;
  const openedThere = place?.page === "projects" ? place.open : undefined;
  // A project chosen from the list is known to be in it; one another page named is known only once
  // a read of the list since then has it.
  const chosenFromList = place?.page === "projects" && place.fromList === true;
  const [notFound, setNotFound] = useState<string | null>(null);
  // Which Agent's conversations show, and whether archived ones do, stays as the user moves between
  // projects.
  const [filters, setFilters] = useState({ agent: "", archived: false });
  const [choice, setChoice] = useState({ chosen, listAt: projects.dataUpdatedAt, known: chosenFromList });
  if (choice.chosen !== chosen) {
    setChoice({ chosen, listAt: projects.dataUpdatedAt, known: chosenFromList });
    // Choosing a project puts away the note that the last one was not found.
    if (chosen !== null) setNotFound(null);
  }
  const list = projects.data ?? [];
  const found = chosen === null ? undefined : list.find((project) => project.id === chosen);
  const readSince = projects.dataUpdatedAt > choice.listAt;
  if (found !== undefined && readSince && !choice.known && choice.chosen === chosen) {
    setChoice({ ...choice, known: true });
  }
  const awaitingPlace = chosen !== null && found === undefined && !choice.known && !readSince;
  // A chosen project the list does not have was hidden or merged away while shown, or another page
  // named one that is gone; either way every project shows instead, and only the second says so.
  // A conversation opened there, such as an archived one whose project lists nothing else, stays
  // open without a note: it is what the user asked to see.
  const gone = chosen !== null && found === undefined && !awaitingPlace && projects.data !== undefined;
  if (gone && !choice.known && openedThere === undefined && notFound !== chosen) setNotFound(chosen);
  useEffect(() => {
    // What was open beside the list stays open over every project.
    if (gone) open({ page: "projects", projectId: null, open: openedThere });
  }, [gone, open, openedThere]);
  const selected = found ?? null;

  const noDataYet = projects.isError && isNoDataYet(projects.error);
  const readFailed = projects.isError && !noDataYet;
  const retryingFirstImport = noDataYet && syncFailure?.retrying === true;
  const missedSources = sync?.state === "synced_with_errors";
  if (
    !retryingFirstImport &&
    (missedSources || syncFailure !== null) &&
    list.length === 0 &&
    (!readFailed || isSourcesUnread(projects.error) || failedWithSync(syncFailure, projects.error))
  ) {
    return (
      <ProjectsReadState>
        {missedSources ? <FirstRun phase="incomplete" /> : <SyncFailure failure={syncFailure} />}
      </ProjectsReadState>
    );
  }

  if (projects.isPending || (awaitingPlace && !readFailed && !retryingFirstImport)) {
    return (
      <ProjectsReadState>
        <SkeletonRows count={6} label={t.readingSessions} />
      </ProjectsReadState>
    );
  }
  // Nothing is shown until the first sync has read something, so a new user sees where Catch
  // reads and how far it has got rather than an empty list.
  if (noDataYet) {
    return (
      <ProjectsReadState>
        <FirstRun phase="reading" progress={sync?.state === "importing" ? sync : undefined} />
      </ProjectsReadState>
    );
  }
  if (projects.isError && (projects.data === undefined || awaitingPlace)) {
    return (
      <ProjectsReadState>
        <ReadError
          title={t.cannotReadConversations}
          error={projects.error}
          onRetry={() => projects.refetch()}
        />
      </ProjectsReadState>
    );
  }
  if (list.length === 0 && openedThere === undefined) {
    // Whether the user hid every project decides what the empty page says, so it waits for that
    // read. Hidden projects are shown again from settings, where the projects are managed.
    const empty =
      hiddenRead.kind === "ready"
        ? hiddenRead.data.length > 0
          ? "every-project-hidden"
          : "no-conversations"
        : hiddenRead.kind === "failed" || hiddenRead.kind === "after-sync"
          ? "hidden-unreadable"
          : "reading";
    return (
      <ProjectsReadState>
        {empty === "reading" && <SkeletonRows count={6} label={t.readingSessions} />}
        {empty === "every-project-hidden" && (
          <>
            <EmptyState title={t.everyProjectHidden}>{t.everyProjectHiddenHint}</EmptyState>
            <div className="projects-empty-action">
              <Button onClick={() => open({ page: "settings", section: "sources" })}>{t.openSettings}</Button>
            </div>
          </>
        )}
        {empty === "hidden-unreadable" && (
          <ReadError title={t.cannotReadHidden} error={hidden.error} onRetry={() => hidden.refetch()} />
        )}
        {empty === "no-conversations" && <NoConversations />}
      </ProjectsReadState>
    );
  }
  return (
    <div className="projects-page" data-board>
      {notFound !== null && <p className="project-not-found">{t.projectNotFound(notFound)}</p>}
      {/* Each scope keeps its own search, filters and time range. */}
      <ProjectsBoard
        key={selected?.id ?? "all"}
        projects={list}
        project={selected}
        opened={place?.page === "projects" ? place.open : undefined}
        open={open}
        filters={filters}
        onFilters={setFilters}
      />
    </div>
  );
}

function ProjectsReadState({ children }: { children: ReactNode }) {
  return (
    <div className="projects-page">
      <WindowDragRegion size="toolbar" />
      <LibraryEntry source={{ kind: "projects" }} standalone />
      {children}
    </div>
  );
}
