import { queryOptions } from "@tanstack/react-query";

import type { Api } from "../api";

const RESULTS = ["search"] as const;
const CONVERSATIONS = ["search-conversations"] as const;

export const searchKeys = {
  all: RESULTS,
  results: (query: string, bodies = false) => [...RESULTS, query, bodies] as const,
  artifacts: (query: string) => [...RESULTS, "artifacts", query] as const,
  conversationsAll: CONVERSATIONS,
  conversations: (query: string) => [...CONVERSATIONS, query] as const,
  prompts: ["prompts"] as const,
};

/** What `query` finds among the user's words, artifacts' and projects' names; nothing is read for `""`. */
export function searchQuery(api: Api, query: string, bodies = false) {
  return queryOptions({
    queryKey: searchKeys.results(query, bodies),
    queryFn: () => api.search(query, bodies),
    enabled: query !== "",
  });
}

/** Shares invalidation with global search, including newly indexed bodies. */
export function searchArtifactsQuery(api: Api, query: string) {
  return queryOptions({
    queryKey: searchKeys.artifacts(query),
    queryFn: () => api.searchArtifacts(query),
    enabled: query !== "",
  });
}

/** Every conversation whose main or child inputs `query` finds; nothing is read for `""`. */
export function searchConversationsQuery(api: Api, query: string) {
  return queryOptions({
    queryKey: searchKeys.conversations(query),
    queryFn: () => api.searchConversations(query),
    enabled: query !== "",
  });
}

/** Every prompt the user sent, and 常用. */
export function promptsQuery(api: Api) {
  return queryOptions({ queryKey: searchKeys.prompts, queryFn: () => api.myPrompts() });
}
