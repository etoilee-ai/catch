import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";

import { useApi, type ConversationMatches, type Session, type SessionPage } from "../../../api";
import { artifactsQuery } from "../../../queries/artifacts";
import { searchConversationsQuery } from "../../../queries/search";
import {
  archivedCountQuery,
  sessionActivityQuery,
  sessionKeys,
  sessionsQuery,
} from "../../../queries/sessions";
import { isWaiting, useReadState } from "../../../widgets/readState";
import { shiftDay } from "./timeline";
import { conversationsOf, sessionKey, type Conversation } from "./tree";

/** How many more conversations each 「显示更早的对话」 adds. */
const PAGE = 50;

/**
 * What the projects page lists: the conversations of `projectId` (`null`: every project) newest
 * first, a page at a time, each with the artifacts it wrote and when it was active in the week ending on `activityDay`.
 * With a `query`, the conversations whose main or child inputs it finds, with how many it found.
 */
export function useBoardData({
  projectId,
  agent,
  archived,
  query,
  activityDay,
}: {
  projectId: string | null;
  agent: string | null;
  archived: boolean;
  query: string;
  activityDay: number;
}) {
  const api = useApi();
  const queryClient = useQueryClient();
  const key = sessionKeys.list({ projectId, agent, archived });
  const scope = JSON.stringify(key);
  // Coming back to a list keeps how far the user had paged: its cached rows show that many, and a
  // smaller limit would take them away again on the next read.
  const startLimit = () => Math.max(PAGE, queryClient.getQueryData<SessionPage>(key)?.sessions.length ?? 0);
  const [paging, setPaging] = useState(() => ({ scope, limit: startLimit() }));
  if (paging.scope !== scope) setPaging({ scope, limit: startLimit() });
  const limit = paging.scope === scope ? paging.limit : PAGE;
  const sessions = useQuery(sessionsQuery(api, { projectId, agent, archived }, limit));
  // Only a longer list the user asked for needs reading here; a list just shown reads the depth it
  // starts from by itself.
  const read = useRef({ scope, limit });
  const { refetch } = sessions;
  useEffect(() => {
    const last = read.current;
    read.current = { scope, limit };
    if (last.scope === scope && limit > last.limit) void refetch();
  }, [scope, limit, refetch]);

  // Whether the list leaves conversations archived in their agent out, so its toggle shows only then.
  const withArchived = useQuery(archivedCountQuery(api, projectId, agent));
  const artifacts = useQuery(artifactsQuery(api, projectId));
  const artifactsRead = useReadState(artifacts);
  const activity = useQuery(
    sessionActivityQuery(api, shiftDay(activityDay, -6), shiftDay(activityDay, 1), projectId),
  );
  const search = useQuery(searchConversationsQuery(api, query));
  const searchRead = useReadState(search);
  const sessionsRead = useReadState(sessions);

  let listed: Session[] = sessions.data?.sessions ?? [];
  let hits: Map<string, ConversationMatches> | null = null;
  if (query !== "") {
    // A search finds recorded inputs in every project, whatever the list has paged in; the list
    // keeps the conversations it shows, each with all that was found in it.
    const found = (search.data ?? []).filter(
      ({ session }) =>
        (projectId === null || session.project_id === projectId) &&
        (agent === null || session.agent === agent),
    );
    hits = new Map(found.map((hit) => [sessionKey(hit.session), hit]));
    listed = found.map(({ session }) => session);
  }
  const conversations: Conversation[] = conversationsOf(
    listed,
    artifacts.data ?? [],
    activity.data ?? [],
    hits,
  );
  const total = sessions.data?.total ?? 0;
  const shown = sessions.data?.sessions.length ?? 0;
  // The user asked for more than is shown, and more exists.
  const wantsMore = shown < Math.min(limit, total);
  return {
    sessions,
    artifacts,
    activity,
    search,
    conversations,
    total,
    /**
     * Conversations archived in their agent, which the list shows only when asked to. It compares
     * two reads, so it counts nothing until both have answered for this filter: otherwise the
     * toggle would show for a moment and take keyboard focus with it when it goes.
     */
    archived:
      sessions.data === undefined || withArchived.data === undefined
        ? 0
        : Math.max(0, withArchived.data.total - (archived ? 0 : sessions.data.total)),
    readingArtifacts: isWaiting(artifactsRead),
    artifactsFailed: artifacts.isError && !isWaiting(artifactsRead),
    /** Still reading what the page lists, or the first sync has not read anything yet. */
    reading:
      isWaiting(sessionsRead) ||
      // A search reads what the first sync has stored; until it has stored something there is
      // nothing to find yet, not nothing found.
      (query !== "" && isWaiting(searchRead)),
    more: {
      remaining: query === "" ? total - shown : 0,
      reading: wantsMore && !sessions.isError,
      failed: wantsMore && sessions.isError,
      load: () => setPaging({ scope, limit: shown + PAGE }),
      // Each request re-reads the whole prefix. Grow geometrically for distant search hits.
      extendToFind: () => setPaging({ scope, limit: Math.min(total, shown * 2) }),
    },
  };
}
