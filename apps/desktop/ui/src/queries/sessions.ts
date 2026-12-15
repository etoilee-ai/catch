import { queryOptions } from "@tanstack/react-query";

import type { Api } from "../api";

/** Which conversations a list shows: one project's (`null`: every project), of one agent or all. */
export interface SessionScope {
  projectId: string | null;
  agent: string | null;
  archived: boolean;
}

const SESSIONS = ["sessions"] as const;
const ACTIVITY = ["session-activity"] as const;

export const sessionKeys = {
  /** Every list of conversations and every count of archived ones. */
  all: SESSIONS,
  /** The key leaves the list's length out: see `sessionsQuery`. */
  list: ({ projectId, agent, archived }: SessionScope) => [...SESSIONS, projectId, agent, archived] as const,
  archivedCount: (projectId: string | null, agent: string | null) =>
    [...SESSIONS, projectId, agent, true, "count"] as const,
  activityAll: ACTIVITY,
  activity: (since: number, until: number, projectId: string | null) =>
    [...ACTIVITY, since, until, projectId] as const,
  latest: ["first-run-recent"] as const,
};

/**
 * The `limit` most recently active conversations of `scope`. Showing more asks for a longer list
 * under the same key, so a refresh is one read however far the user went, and a failed read keeps
 * what is already shown.
 */
export function sessionsQuery(api: Api, scope: SessionScope, limit: number) {
  return queryOptions({
    queryKey: sessionKeys.list(scope),
    queryFn: () => api.listSessions(scope.projectId, scope.agent, scope.archived, limit),
  });
}

/** How many conversations of a project (`null`: every project) and agent are archived in their agent. */
export function archivedCountQuery(api: Api, projectId: string | null, agent: string | null) {
  return queryOptions({
    queryKey: sessionKeys.archivedCount(projectId, agent),
    queryFn: () => api.listSessions(projectId, agent, true, 1),
  });
}

/** Bounded activity for the timeline window and project. */
export function sessionActivityQuery(api: Api, since: number, until: number, projectId: string | null) {
  return queryOptions({
    queryKey: sessionKeys.activity(since, until, projectId),
    queryFn: () => api.sessionActivity(since, until, projectId),
  });
}

/** The most recently active conversation that is not archived. */
export function latestSessionQuery(api: Api) {
  return queryOptions({
    queryKey: sessionKeys.latest,
    queryFn: () => api.listSessions(null, null, false, 1),
  });
}
