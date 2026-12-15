import { queryOptions } from "@tanstack/react-query";

import type { Api } from "../api";

/** Every artifact list: of all projects and of each one. */
const ALL = ["artifacts"] as const;
const HISTORY = ["artifact-history"] as const;
const PREVIEW = ["artifact-preview"] as const;

export const artifactKeys = {
  all: ALL,
  list: (projectId: string | null) => [...ALL, projectId] as const,
  histories: HISTORY,
  changes: (path: string) => [...HISTORY, path, "changes"] as const,
  history: (path: string) => [...HISTORY, path] as const,
  previews: PREVIEW,
  preview: (path: string) => [...PREVIEW, path] as const,
};

/** The files agents wrote in `projectId` (`null`: every project). */
export function artifactsQuery(api: Api, projectId: string | null) {
  return queryOptions({
    queryKey: artifactKeys.list(projectId),
    queryFn: () => api.listArtifacts(projectId),
  });
}

/** A listed artifact as the projects page shows it in place. */
export function artifactPreviewQuery(api: Api, path: string) {
  return queryOptions({
    queryKey: artifactKeys.preview(path),
    queryFn: () => api.previewArtifact(path),
  });
}

/** The recorded writes for the selected artifact, without reading its contents. */
export function artifactHistoryQuery(api: Api, path: string) {
  return queryOptions({ queryKey: artifactKeys.history(path), queryFn: () => api.artifactHistory(path) });
}

/** Patches stay in memory only while history is open and are invalidated with its metadata. */
export function artifactChangesQuery(api: Api, path: string) {
  return queryOptions({
    queryKey: artifactKeys.changes(path),
    queryFn: () => api.artifactChanges(path),
    gcTime: 0,
  });
}
