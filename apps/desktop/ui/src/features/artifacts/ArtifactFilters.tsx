import { useQuery } from "@tanstack/react-query";
import { useApi, type Artifact, type ArtifactKind } from "../../api";
import { searchArtifactsQuery } from "../../queries/search";
import { SkeletonRows } from "../../shared/states";
import { useReadView } from "../../widgets/ReadView";
import { useEffect, useState, type RefObject } from "react";

import { useMessages } from "../../lib/i18n";
import { FilterMenu } from "../../shared/FilterMenu";
import { MoreMenu } from "../../shared/MoreMenu";
import { ProjectSquare } from "../../shared/marks";
import { SearchField } from "../../shared/SearchField";
import type { useProjectLookup } from "../../shared/projectLabels";
import { messages } from "./messages";

const ALL = "all";
const KINDS: { kind: ArtifactKind; label: "document" | "webPage" | "spreadsheet" | "image" }[] = [
  { kind: "document", label: "document" },
  { kind: "web_page", label: "webPage" },
  { kind: "spreadsheet", label: "spreadsheet" },
  { kind: "image", label: "image" },
];

function useArtifactMatches(term: string) {
  const api = useApi();
  const t = useMessages(messages);
  const [settled, setSettled] = useState("");
  useEffect(() => {
    if (term === settled) return;
    const timer = setTimeout(() => setSettled(term), 200);
    return () => clearTimeout(timer);
  }, [term, settled]);
  const read = useQuery(searchArtifactsQuery(api, term === settled ? term : ""));
  const view = useReadView(read, {
    title: t.cannotSearch,
    reading: <SkeletonRows count={3} label={t.searching} delayed />,
  });
  if (!term) return { settled: true, hits: null, waiting: null, refreshing: false };
  if (!view.ready) return { settled: false, hits: null, waiting: view.shown, refreshing: false };
  return {
    settled: term === settled && read.isSuccess && !read.isFetching,
    hits: new Map(view.data.map((hit) => [hit.path, hit])),
    waiting: null,
    refreshing: read.isFetching,
  };
}

/** Missing records stay searchable on request, with counts following the visible list. */
export function useArtifactFilters(all: Artifact[], projectOf: ReturnType<typeof useProjectLookup>) {
  const t = useMessages(messages);
  const [project, setProject] = useState(ALL);
  const [kind, setKind] = useState(ALL);
  const [search, setSearch] = useState("");
  const [showMissing, setShowMissing] = useState(false);
  const needle = search.trim();
  const { hits, waiting, refreshing, settled } = useArtifactMatches(needle);
  const named = hits
    ? all.filter((file) => {
        const hit = hits.get(file.path);
        return hit && !(file.missing && hit.body);
      })
    : all;
  const inScope = (artifact: Artifact) =>
    (project === ALL || artifact.project_id === project) && (kind === ALL || artifact.kind === kind);
  // A background refresh can drop a body-only hit before the file list reports it missing.
  // Only a user change to the filters should dismiss the reader and its recovery actions.
  const scope = JSON.stringify([project, kind, needle, showMissing]);
  const [applied, setApplied] = useState(scope);
  const changed = settled && applied !== scope;
  if (changed) setApplied(scope);
  const hasMissing = named.some((artifact) => inScope(artifact) && artifact.missing);
  const matches = named.filter((artifact) => showMissing || !artifact.missing);
  const projectOptions = [
    {
      value: ALL,
      label: t.allProjects,
      count: waiting ? undefined : matches.filter((a) => kind === ALL || a.kind === kind).length,
    },
    ...[...new Set(all.map((artifact) => artifact.project_id))].map((id) => ({
      value: id,
      label: projectOf(id).label,
      mark: <ProjectSquare color={projectOf(id).color} small />,
      count: waiting
        ? undefined
        : matches.filter((a) => a.project_id === id && (kind === ALL || a.kind === kind)).length,
    })),
  ];
  const kindOptions = [
    {
      value: ALL,
      label: t.allKinds,
      count: waiting ? undefined : matches.filter((a) => project === ALL || a.project_id === project).length,
    },
    ...KINDS.map(({ kind: value, label }) => ({
      value,
      label: t[label],
      count: waiting
        ? undefined
        : matches.filter((a) => a.kind === value && (project === ALL || a.project_id === project)).length,
    })),
  ];
  return {
    project,
    setProject,
    kind,
    setKind,
    search,
    setSearch,
    showMissing,
    setShowMissing,
    hasMissing,
    projectOptions,
    kindOptions,
    hits,
    waiting,
    refreshing,
    excludes: (file: Artifact) => changed && (!inScope(file) || !matches.includes(file)),
    shown: matches.filter(inScope),
    filtered: project !== ALL || kind !== ALL || needle !== "",
    clear: () => {
      setProject(ALL);
      setKind(ALL);
      setSearch("");
    },
  };
}

export function ArtifactFilters({
  filters,
  inputRef,
  onToggleMissing,
}: {
  filters: ReturnType<typeof useArtifactFilters>;
  inputRef: RefObject<HTMLInputElement | null>;
  onToggleMissing: () => void;
}) {
  const t = useMessages(messages);
  return (
    <>
      <div className="artifacts-filters">
        <SearchField
          label={t.search}
          placeholder={t.searchPlaceholder}
          busy={filters.refreshing ? t.searching : undefined}
          value={filters.search}
          onChange={filters.setSearch}
          inputRef={inputRef}
        />
        <FilterMenu
          options={filters.projectOptions}
          value={filters.project}
          onChange={filters.setProject}
          searchLabel={t.findProject}
        />
        <FilterMenu options={filters.kindOptions} value={filters.kind} onChange={filters.setKind} />
        {(filters.showMissing || filters.hasMissing) && (
          <MoreMenu
            toolbar
            label={t.moreOptions}
            items={[
              {
                label: t.showMissing,
                checked: filters.showMissing,
                onSelect: onToggleMissing,
              },
            ]}
          />
        )}
      </div>
      {filters.filtered && (
        <p className="artifacts-count">
          {!filters.waiting && t.count(filters.shown.length)}
          <button type="button" className="artifact-link" onClick={filters.clear}>
            {t.clearFilters}
          </button>
        </p>
      )}
    </>
  );
}
