import { WindowDragRegion } from "../../shared/WindowDragRegion";
import { useProjectLookup } from "../../shared/projectLabels";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";

import { isFileMissing, isNotOpenable, useApi, errorDetail, failureSentence } from "../../api";
import { useLocale, useMessages } from "../../lib/i18n";
import { artifactKeys, artifactsQuery } from "../../queries/artifacts";
import { projectsQuery } from "../../queries/projects";
import { isWindows } from "../../lib/platform";
import { useAgentName } from "../../widgets/agents";
import { ArtifactPreviewPane } from "../../widgets/ArtifactPreviewPane";
import { previewMessages } from "../../widgets/artifactPreviewMessages";
import { useConversationNavigation, usePreviewFocus } from "../../widgets/previewNavigation";
import { type Place } from "../../shared/places";
import { useShortcut } from "../../shared/keyboard";
import { EmptyState, SkeletonRows } from "../../shared/states";
import { ProblemText } from "../../widgets/ProblemText";
import type { SyncFailureInfo } from "../../widgets/SyncFailure";
import { ArtifactRow } from "./ArtifactRow";
import { ArtifactFilters, useArtifactFilters } from "./ArtifactFilters";
import { dayOf, fileName, type Day } from "../../shared/files";
import { messages } from "./messages";
import "./ArtifactsPage.css";
import { useReadView } from "../../widgets/ReadView";

const DAYS: Day[] = ["today", "yesterday", "earlier"];
const SEARCH_GROUPS = ["byName", "byBody"] as const;

/** Why opening or revealing a file failed; `error` when the failing system has words of its own. */
type Notice = { text: string; error?: unknown };

function ArtifactsNotice({ notice }: { notice: Notice }) {
  return (
    <ProblemText className="artifacts-notice" role="alert" detail={errorDetail(notice.error)}>
      {notice.text}
    </ProblemText>
  );
}

/** The files agents wrote for the user to read, newest first, grouped by day (PRD FR-29). */
export function ArtifactsPage({
  syncFailure,
  open,
}: {
  syncFailure: SyncFailureInfo | null;
  open: (place: Place) => void;
}) {
  const api = useApi();
  const queryClient = useQueryClient();
  const t = useMessages(messages);
  const locale = useLocale();
  const previewText = useMessages(previewMessages);
  const agentName = useAgentName();
  const artifacts = useQuery(artifactsQuery(api, null));
  const view = useReadView(artifacts, {
    title: t.cannotRead,
    reading: <SkeletonRows count={6} label={t.reading} />,
    syncFailure,
  });
  const projects = useQuery(projectsQuery(api));
  const projectOf = useProjectLookup(projects.data ?? []);
  const filters = useArtifactFilters(artifacts.data ?? [], projectOf);
  const [selection, setSelection] = useState<{ path: string; revision: number } | null>(null);
  const selectedPath = selection?.path;
  const list = useRef<HTMLDivElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const { attachList, openConversation } = useConversationNavigation(list, searchInput, open);
  const openedFrom = useRef<{ trigger: HTMLButtonElement; scrollTop: number } | null>(null);
  // The outcome of the last open or reveal the user asked for, when it failed.
  const [notice, setNotice] = useState<Notice | null>(null);
  const selected = artifacts.data?.find((artifact) => artifact.path === selectedPath);
  // Keep the reader through debounce, failed reads and refreshes. A cleared filter must
  // not resurrect a selection the new results already dismissed.
  if (selected && filters.excludes(selected)) setSelection(null);
  const previewOpen = selected !== undefined;
  // WebKit can leave focus on the body after a toolbar click.
  useShortcut({ key: "Escape" }, (event) => {
    if (!previewOpen || (event.target instanceof Element && event.target.closest("dialog[open]"))) return;
    event.preventDefault();
    setSelection(null);
  });

  usePreviewFocus(previewOpen, openedFrom, list, searchInput);

  if (!view.ready)
    return (
      <div className="artifacts-page">
        <WindowDragRegion />
        {view.shown}
      </div>
    );
  const all = view.data;
  const { shown, hits } = filters;
  const toggleMissing = () => {
    if (filters.showMissing && selected?.missing) setSelection(null);
    filters.setShowMissing(!filters.showMissing);
  };

  const act = (call: (path: string) => Promise<void>) => (path: string) => {
    setNotice(null);
    return call(path).catch((error: unknown) => {
      if (isFileMissing(error)) {
        setNotice({ text: t.fileMissing(fileName(path)) });
        void queryClient.invalidateQueries({ queryKey: artifactKeys.all });
      } else if (isNotOpenable(error)) {
        setNotice({ text: previewText.notOpenable(fileName(path), isWindows) });
      } else {
        setNotice({ text: failureSentence(t.cannotOpen, error, locale), error });
      }
    });
  };
  const actions = {
    open: act((path) => api.openArtifact(path)),
    reveal: act((path) => api.revealArtifact(path)),
  };

  return (
    <div className="artifacts-page">
      <WindowDragRegion />
      <div className="artifacts-content" data-preview={previewOpen || undefined}>
        <h1 className="artifacts-title">{t.title}</h1>
        <p className="artifacts-intro">{t.intro}</p>
        {all.length === 0 ? (
          <EmptyState title={t.noneYet}>{t.noneYetHint}</EmptyState>
        ) : (
          <>
            <ArtifactFilters filters={filters} inputRef={searchInput} onToggleMissing={toggleMissing} />
            {notice !== null && <ArtifactsNotice notice={notice} />}
            <div className="artifacts-layout">
              <div
                className="artifacts-results"
                data-refreshing={filters.refreshing || undefined}
                ref={attachList}
              >
                {filters.waiting ??
                  (shown.length === 0 ? (
                    <NoMatches filters={filters} toggleMissing={toggleMissing} />
                  ) : (
                    (hits ? SEARCH_GROUPS : DAYS).map((day) => {
                      const items = shown.filter((artifact) =>
                        hits
                          ? (hits.get(artifact.path)?.body ? "byBody" : "byName") === day
                          : dayOf(artifact.written_at) === day,
                      );
                      if (items.length === 0) return null;
                      return (
                        <section key={day} className="artifacts-day" aria-label={t[day]}>
                          <h2 className="artifacts-day-label">{t[day]}</h2>
                          <ul className="artifacts-list">
                            {items.map((artifact) => (
                              <ArtifactRow
                                key={artifact.path}
                                artifact={artifact}
                                hit={hits?.get(artifact.path)}
                                project={projectOf(artifact.project_id)}
                                agent={agentName(artifact.agent)}
                                actions={actions}
                                selected={artifact.path === selectedPath}
                                onPreview={(trigger) => {
                                  if (!previewOpen) {
                                    openedFrom.current = { trigger, scrollTop: list.current?.scrollTop ?? 0 };
                                  }
                                  // Only an explicit body selection should restart location, even in the same file.
                                  const body = hits?.get(artifact.path)?.body;
                                  setSelection((previous) => ({
                                    path: artifact.path,
                                    revision: (previous?.revision ?? 0) + (body ? 1 : 0),
                                  }));
                                }}
                                onOpenConversation={(trigger) => openConversation(artifact, trigger)}
                              />
                            ))}
                          </ul>
                        </section>
                      );
                    })
                  ))}
              </div>
              {selected !== undefined && (
                <ArtifactPreviewPane
                  key={JSON.stringify([selected.path, selection?.revision])}
                  artifact={{ ...selected, body: selected.missing ? null : hits?.get(selected.path)?.body }}
                  project={projectOf(selected.project_id)}
                  conversation={t.openConversation}
                  onOpenConversation={(trigger, write) => openConversation(write ?? selected, trigger)}
                  onClose={() => setSelection(null)}
                  fromArtifacts
                />
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

function NoMatches({
  filters,
  toggleMissing,
}: {
  filters: ReturnType<typeof useArtifactFilters>;
  toggleMissing: () => void;
}) {
  const t = useMessages(messages);
  return (
    <div className="artifacts-none">
      {!filters.showMissing && filters.hasMissing ? (
        <>
          <p>{t.onlyMissing}</p>
          <button type="button" className="artifact-link" onClick={toggleMissing}>
            {t.viewMissing}
          </button>
        </>
      ) : (
        t.noMatch
      )}
    </div>
  );
}
