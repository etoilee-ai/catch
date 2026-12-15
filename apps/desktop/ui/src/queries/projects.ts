import { queryOptions } from "@tanstack/react-query";

import type { Api } from "../api";

const OVERVIEW = ["project-overview"] as const;
const PLACED = ["placed-sessions"] as const;
const ACTIVITY = ["project-activity"] as const;
const PURPOSES = ["project-purposes"] as const;

export const projectKeys = {
  list: ["projects"] as const,
  hidden: ["hidden-projects"] as const,
  overviews: OVERVIEW,
  overview: (projectId: string) => [...OVERVIEW, projectId] as const,
  changes: ["project-changes"] as const,
  placedAll: PLACED,
  placed: (projectId: string) => [...PLACED, projectId] as const,
  /** Every project's activity, over spans and in total. */
  activityAll: ACTIVITY,
  /** Keyed by the first span, so a new day asks again. */
  activity: (range: string, firstStart: number | undefined) => [...ACTIVITY, range, firstStart] as const,
  totals: [...ACTIVITY, "total"] as const,
  purposesAll: PURPOSES,
  purposes: (projectIds: readonly string[]) => [...PURPOSES, ...projectIds] as const,
  folderAccess: ["folder-access"] as const,
};

export function projectsQuery(api: Api) {
  return queryOptions({ queryKey: projectKeys.list, queryFn: () => api.listProjects() });
}

/** The folders macOS protects that hold projects, and what macOS answered in each (ADR-0011). */
export function folderAccessQuery(api: Api) {
  return queryOptions({ queryKey: projectKeys.folderAccess, queryFn: () => api.folderAccess() });
}

/** The projects the user hid, which the project list leaves out. */
export function hiddenProjectsQuery(api: Api) {
  return queryOptions({ queryKey: projectKeys.hidden, queryFn: () => api.hiddenProjects() });
}

/**
 * What a project is for, as its page shows under its name and its edit form starts from (`""`:
 * unclassified conversations).
 */
export function projectOverviewQuery(api: Api, projectId: string) {
  return queryOptions({
    queryKey: projectKeys.overview(projectId),
    queryFn: () => api.projectOverview(projectId),
  });
}

/** What every project's row can undo, read once for the whole list. */
export function projectChangesQuery(api: Api) {
  return queryOptions({ queryKey: projectKeys.changes, queryFn: () => api.projectChanges() });
}

/** The conversations the user put into `projectId` by hand. */
export function placedSessionsQuery(api: Api, projectId: string) {
  return queryOptions({
    queryKey: projectKeys.placed(projectId),
    queryFn: () => api.placedSessions(projectId),
  });
}

/** Each project's activity over the spans of `range`, from `starts` to `end`. */
export function projectActivityQuery(api: Api, range: string, starts: number[], end: number) {
  return queryOptions({
    queryKey: projectKeys.activity(range, starts[0]),
    queryFn: () => api.projectActivity(starts, end),
  });
}

/** No spans: only how many conversations each project holds, by agent. */
export function projectTotalsQuery(api: Api, now: number) {
  return queryOptions({ queryKey: projectKeys.totals, queryFn: () => api.projectActivity([], now) });
}

/**
 * What each of `projectIds` is for, read at once and keyed by the ids, so a list that reorders asks
 * nothing new. Nothing is read for no ids.
 */
export function projectPurposesQuery(api: Api, projectIds: string[]) {
  return queryOptions({
    queryKey: projectKeys.purposes(projectIds),
    queryFn: async () => {
      const purposes = await api.projectPurposes(projectIds);
      return new Map(projectIds.map((id, index) => [id, purposes[index] ?? null]));
    },
    enabled: projectIds.length > 0,
  });
}
