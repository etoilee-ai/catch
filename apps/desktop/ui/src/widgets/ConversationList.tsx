import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState, type ReactNode } from "react";

import { useApi } from "../api";
import type { Session, SessionPage } from "../api";
import { formatDuration, formatRecency } from "../lib/format";
import { defineMessages, useLocale, useMessages } from "../lib/i18n";
import { chatRelaysQuery } from "../queries/chat";
import { sessionKeys, sessionsQuery } from "../queries/sessions";
import { useAgentName } from "./agents";
import { Button } from "../shared/Button";
import { useConversationLabel } from "../shared/firstSentence";
import { EmptyState, SkeletonRows } from "../shared/states";
import "./ConversationList.css";
import { useOpenPlace } from "../shared/navigation";
import { conversationPlace } from "../shared/places";
import { ReadError } from "./ReadError";
import { useReadView } from "./ReadView";

const plural = (count: number, one: string, other: string) => `${count} ${count === 1 ? one : other}`;

const messages = defineMessages(
  {
    relay: (name: string) => `接力自 ${name}`,
    conversations: "对话",
    reading: "正在读取对话",
    none: "没有对话",
    noneOfAgent: (agent: string) => `这里没有 ${agent} 的对话`,
    noTextInput: "（没有文字输入）",
    turns: (turns: number) => `${turns} 轮`,
    showEarlier: (remaining: number) => `显示更早的对话（还有 ${remaining} 个）`,
    readingEarlier: "正在读取更早的对话…",
    cannotReadEarlier: "读不到更早的对话",
    archived: "已归档",
  },
  {
    relay: (name) => `Continued from ${name}`,
    conversations: "Conversations",
    reading: "Reading conversations",
    none: "No conversations",
    noneOfAgent: (agent) => `No ${agent} conversations here`,
    noTextInput: "(no text input)",
    turns: (turns) => plural(turns, "turn", "turns"),
    showEarlier: (remaining) => `Show earlier conversations (${remaining} more)`,
    readingEarlier: "Reading earlier conversations…",
    cannotReadEarlier: "Can't read earlier conversations",
    archived: "Archived",
  },
);

/** How many more conversations each "show earlier" adds. */
const PAGE = 50;

interface ListProps {
  projectId: string | null;
  /** Only this agent's conversations, or every agent's for `null`. */
  agent: string | null;
  /** Also the conversations the user archived in their agent. */
  archived: boolean;
  cannotRead: string;
  /** What the user can do with a conversation, at the end of its row; nothing for `null`. */
  renderActions?: (session: Session) => ReactNode;
}

/**
 * The conversations of a project (`""` for unclassified ones), or of every shown project for
 * `null`, most recently active first, down to the oldest a page at a time (PRD FR-33).
 * `cannotRead` titles the error when the list cannot be read.
 */
export function ConversationList(props: ListProps) {
  // Each list keeps its own paging, starting from as many rows as its cache already holds.
  const scope = props.projectId === null ? "all" : `project:${props.projectId}`;
  return <PagedList key={`${scope}/${props.agent ?? ""}/${props.archived}`} {...props} />;
}

function PagedList({ projectId, agent, archived, cannotRead, renderActions }: ListProps) {
  const api = useApi();
  const t = useMessages(messages);
  const agentName = useAgentName();
  const queryClient = useQueryClient();
  // Coming back to a list keeps how far the user had paged: its cached rows show that many, and a
  // smaller limit would take them away again on the next read.
  const scope = { projectId, agent, archived };
  const [limit, setLimit] = useState(() =>
    Math.max(PAGE, queryClient.getQueryData<SessionPage>(sessionKeys.list(scope))?.sessions.length ?? 0),
  );
  const list = useQuery(sessionsQuery(api, scope, limit));
  // Only a longer list the user asked for needs reading here; on mounting, the query reads the
  // depth it starts from by itself.
  const read = useRef(limit);
  const { refetch } = list;
  useEffect(() => {
    if (limit === read.current) return;
    read.current = limit;
    void refetch();
  }, [limit, refetch]);

  const view = useReadView(list, {
    title: cannotRead,
    reading: <SkeletonRows count={4} label={t.reading} />,
  });
  if (!view.ready) return view.shown;
  const { sessions, total } = view.data;
  if (sessions.length === 0) {
    return <EmptyState title={agent === null ? t.none : t.noneOfAgent(agentName(agent))} />;
  }
  // The user asked for more than is shown, and more exists.
  const wantsMore = sessions.length < Math.min(limit, total);
  return (
    <>
      <ul className="conversation-list" aria-label={t.conversations}>
        {sessions.map((session) => (
          <ConversationRow
            key={`${session.agent}:${session.session_id}`}
            session={session}
            actions={renderActions?.(session)}
          />
        ))}
      </ul>
      {wantsMore && list.isError ? (
        <ReadError title={t.cannotReadEarlier} error={list.error} onRetry={() => list.refetch()} />
      ) : (
        sessions.length < total && (
          <div className="conversation-more">
            <Button onClick={() => setLimit(sessions.length + PAGE)} disabled={wantsMore}>
              {wantsMore ? t.readingEarlier : t.showEarlier(total - sessions.length)}
            </Button>
          </div>
        )
      )}
    </>
  );
}

/** The title and recorded facts of a conversation, with the first sentence on hover. */
function ConversationRow({ session, actions }: { session: Session; actions: ReactNode }) {
  const api = useApi();
  const relays = useQuery(chatRelaysQuery(api));
  const relay = relays.data?.find(
    (item) => item.agent === session.agent && item.session_id === session.session_id,
  );
  const open = useOpenPlace();
  const locale = useLocale();
  const t = useMessages(messages);
  const agentName = useAgentName();
  const labelOf = useConversationLabel();
  const { title, first } = labelOf(session);
  const lasted =
    session.started_at === null || session.updated_at === null
      ? []
      : [formatDuration(session.updated_at - session.started_at, locale)];
  const facts = [agentName(session.agent), t.turns(session.turn_count), ...lasted].join(" · ");
  return (
    <li className="conversation">
      <button
        className="conversation-name conversation-open"
        title={first ?? title ?? undefined}
        onClick={() => open?.(conversationPlace(session))}
      >
        {title ?? t.noTextInput}
        {relay && (
          <small className="conversation-relay">
            {t.relay(`${agentName(relay.source_agent)} · ${relay.source_session_id}`)}
          </small>
        )}
      </button>
      {session.archived && <span className="conversation-archived">{t.archived}</span>}
      <span className="conversation-facts">{facts}</span>
      <span className="conversation-recent">{formatRecency(session.updated_at, locale)}</span>
      {actions != null && <span className="conversation-actions">{actions}</span>}
    </li>
  );
}
