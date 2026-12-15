import { useQuery } from "@tanstack/react-query";

import { failureSentence, useApi } from "../api";
import { formatRecency, isJustNow } from "../lib/format";
import { useLocale, useMessages, type Locale } from "../lib/i18n";
import { useNow } from "../lib/now";
import { syncStateQuery } from "../queries/app";
import { sourceHealthQuery } from "../queries/sources";
import { useAgents } from "../widgets/agents";
import { readExplainedBySync } from "../widgets/SyncFailure";
import { AgentDot } from "../shared/marks";
import { SkeletonBlock } from "../shared/states";
import { Tooltip } from "../shared/Tooltip";
import { agentsState, agentStatus, healthRead, type AgentStatus } from "./agentsState";
import { messages } from "./messages";

type Messages = (typeof messages)[Locale];

function statusText(
  status: AgentStatus,
  t: Messages,
  locale: Locale,
  now: Date,
): { text: string; tone: string } {
  switch (status.kind) {
    case "unreadable":
      return { text: t.agentUnreadable(status.count), tone: "warning" };
    case "lastSynced":
      // As settings words the same stored time, which keeps the row as short as the others.
      return {
        text: isJustNow(status.at, now) ? t.agentSyncedJustNow : formatRecency(status.at, locale, now),
        tone: "idle",
      };
    case "notSynced":
      return { text: t.agentNotSynced, tone: "idle" };
    case "noConversations":
      return { text: t.agentNoConversations, tone: "idle" };
    case "synced":
      return { text: t.agentSynced, tone: "ok" };
  }
}

/**
 * The rail's way into the Agents Catch reads: the first three Agents' dots, how many there are and
 * one dot for how they stand — yellow when any has records Catch could not read. It holds any number
 * of Agents; its card lists each one. While a long read runs, or what was read is parsed again
 * after an update, it says how far it has got instead, and the card says what parsing again means;
 * while `catch sync` holds the store it says Catch waits for it, and the card says until when.
 * It draws no dot while there is nothing to judge yet: during a read, while `catch sync` holds the
 * store, and before the state is known. When the sources' health cannot be read, its card says why
 * and the entry leads to settings, whose source list reads it again and offers its retry; a card
 * that shows on hover holds no button of its own.
 */
export function AgentEntry({ onOpen }: { onOpen: () => void }) {
  const api = useApi();
  const t = useMessages(messages);
  const locale = useLocale();
  // A wait answers nothing new for minutes, so the clock alone keeps "N 分钟前" true.
  const now = useNow();
  const agentsRead = useAgents();
  const agents = agentsRead.data ?? [];
  // Until the agents are read their count is unknown, not zero.
  const agentsKnown = agentsRead.data !== undefined;
  const healthQuery = useQuery(sourceHealthQuery(api));
  const health = healthRead(healthQuery, locale);
  const sync = useQuery(syncStateQuery(api)).data;
  const statuses = agents.map((agent) => {
    const source = health.sources?.find((each) => each.agent === agent.id);
    return {
      agent,
      status: source === undefined ? null : statusText(agentStatus(source, sync), t, locale, now),
    };
  });
  const state = agentsState(sync, health);
  return (
    <Tooltip
      className="agent-entry-anchor"
      placement="above"
      span
      content={
        <>
          <span className="tooltip-label">{t.readAgents}</span>
          {statuses.map(({ agent, status }) => (
            <span key={agent.id} className="agent-entry-row">
              <AgentDot agent={agent.id} />
              <span className="agent-entry-name">{agent.name}</span>
              {status !== null && (
                <span className="agent-entry-status" data-tone={status.tone}>
                  {status.text}
                </span>
              )}
            </span>
          ))}
          {state.kind === "reindexing" && <span className="agent-entry-note">{t.reindexingNote}</span>}
          {state.kind === "waiting" && <span className="agent-entry-note">{t.waitingForCliNote}</span>}
          {sync?.state === "failed" && <span className="agent-entry-problem">{t.syncFailureHint}</span>}
          {health.problem !== null &&
            !(
              sync?.state === "failed" && readExplainedBySync({ ...sync, retrying: false }, healthQuery.error)
            ) && (
              <span className="agent-entry-problem">
                {failureSentence(
                  health.sources === undefined ? t.cannotReadStatus : t.cannotRefreshStatus,
                  healthQuery.error,
                  locale,
                )}
              </span>
            )}
          <span className="agent-entry-foot">
            {sync?.state === "failed"
              ? t.syncDetailsInSettings
              : health.problem === null
                ? t.manageInSettings
                : t.retryInSettings}
          </span>
        </>
      }
    >
      {(describedBy) => (
        <button
          type="button"
          className="agent-entry"
          aria-label={agentsKnown ? t.agentsAria(agents.length, state) : t.readingAgents}
          aria-describedby={describedBy}
          onClick={onOpen}
        >
          <span className="agent-entry-dots">
            {agents.slice(0, 3).map((agent) => (
              <AgentDot key={agent.id} agent={agent.id} />
            ))}
          </span>
          {agents.length > 3 && <span className="agent-entry-more">+{agents.length - 3}</span>}
          {state.kind === "reading" ? (
            <span role="status">{t.reading(state.files)}</span>
          ) : state.kind === "reindexing" ? (
            <span role="status">{t.reindexing(state.files)}</span>
          ) : state.kind === "waiting" ? (
            <span role="status">{t.waitingForCli}</span>
          ) : state.kind === "failed" ? (
            <span role="status">{t.syncFailed}</span>
          ) : agentsKnown ? (
            <span>{t.agentCount(agents.length)}</span>
          ) : (
            <SkeletonBlock shape="line" className="agent-entry-skeleton" />
          )}
          {state.kind !== "reading" &&
            state.kind !== "reindexing" &&
            state.kind !== "waiting" &&
            state.kind !== "unknown" && (
              <span className="agent-entry-state" data-tone={state.kind === "synced" ? "ok" : "warning"} />
            )}
        </button>
      )}
    </Tooltip>
  );
}
