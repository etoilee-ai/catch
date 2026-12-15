import { queryOptions } from "@tanstack/react-query";

import type { Api } from "../api";

export const appKeys = {
  localData: ["local-data"] as const,
  markdownGeneration: ["markdown-generation"] as const,
  markdownLibrary: ["markdown-library"] as const,
  firstRun: ["first-run"] as const,
  syncState: ["sync-state"] as const,
  syncStall: ["sync-stall"] as const,
  watchProblem: ["watch-problem"] as const,
  version: ["app-version"] as const,
  homeDir: ["home-dir"] as const,
  agents: ["agents"] as const,
};

/** Whether the user already entered Catch once; a failed read is shown at once, not retried. */
export function firstRunQuery(api: Api) {
  return queryOptions({ queryKey: appKeys.firstRun, queryFn: () => api.firstRunDone(), retry: false });
}

export function localDataQuery(api: Api) {
  return queryOptions({ queryKey: appKeys.localData, queryFn: () => api.localData("storage", null) });
}
export function syncStateQuery(api: Api) {
  return queryOptions({ queryKey: appKeys.syncState, queryFn: () => api.syncState() });
}

export function syncStallQuery(api: Api) {
  return queryOptions({ queryKey: appKeys.syncStall, queryFn: () => api.syncStall() });
}

export function watchProblemQuery(api: Api) {
  return queryOptions({ queryKey: appKeys.watchProblem, queryFn: () => api.watchProblem() });
}

/** The running build's version, which no change while it runs can alter. */
export function appVersionQuery(api: Api) {
  return queryOptions({ queryKey: appKeys.version, queryFn: () => api.appVersion(), staleTime: "static" });
}

/** The user's home directory, which does not change while Catch runs. */
export function homeDirQuery(api: Api) {
  return queryOptions({ queryKey: appKeys.homeDir, queryFn: () => api.homeDir(), staleTime: Infinity });
}

/** The agents Catch reads, as its adapters report them; they change only with a new build. */
export function agentsQuery(api: Api) {
  return queryOptions({ queryKey: appKeys.agents, queryFn: () => api.listAgents(), staleTime: Infinity });
}

export function markdownGenerationQuery(api: Api) {
  return queryOptions({ queryKey: appKeys.markdownGeneration, queryFn: () => api.markdownGeneration() });
}

export function markdownLibraryQuery(api: Api) {
  return queryOptions({ queryKey: appKeys.markdownLibrary, queryFn: () => api.markdownLibrary() });
}
