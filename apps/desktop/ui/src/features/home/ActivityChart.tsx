import type { CSSProperties } from "react";

import type { Agent, AgentActivity } from "../../api";
import { useLocale, useMessages } from "../../lib/i18n";
import { SkeletonBlock } from "../../shared/states";
import { AgentDot } from "../../shared/marks";
import { messages } from "./messages";
import { formatSpan, type Range } from "./spans";
import { dailyTotals } from "./activity";
import { ActivityAnnouncement, useActivityColumn } from "./ActivityRow";

/** The height of a column's cell, as the design draws it: a short bar when nothing happened. */
function cellHeight(count: number, max: number): number {
  if (count === 0) return 3;
  return Math.max(3, Math.round((count / Math.max(max, 1)) * 11));
}

/** The minimum belongs to the whole stack; no empty Agent or gap takes height from its colours. */
function DailyStack({
  agents,
  count,
  total,
  max,
}: {
  agents: Agent[];
  count: (agent: string) => number;
  total: number;
  max: number;
}) {
  if (total === 0) return <span className="activity-cell" />;
  return (
    <span className="activity-stack" style={{ "--activity-share": total / max } as CSSProperties}>
      {agents.map((agent) => {
        const value = count(agent.id);
        return (
          value > 0 && (
            <span
              key={agent.id}
              className="activity-cell"
              data-agent={agent.id}
              data-lit
              style={{ height: `${(100 * value) / total}%` }}
            />
          )
        );
      })}
    </span>
  );
}

/**
 * A project's activity in the home table: a column per day, week or month, and in it a cell per
 * Agent. Days stack counts on a shared scale. Weeks and months scale each Agent's cell.
 * Hovering a column shows a card with its date and each Agent's count.
 */
export function ActivityChart({
  range,
  starts,
  agents,
  activity,
  max,
  unknown,
  failed,
}: {
  range: Range;
  starts: number[];
  agents: Agent[];
  activity: AgentActivity[] | undefined;
  max: number;
  /** Said instead of counts while the range's activity is read or could not be: no zero is drawn. */
  unknown?: string;
  failed?: boolean;
}) {
  const t = useMessages(messages);
  const locale = useLocale();
  const { hovered, setHovered } = useActivityColumn();
  if (unknown !== undefined) {
    return (
      <span className="activity-chart" role="img" aria-label={unknown} data-failed={failed || undefined}>
        <SkeletonBlock shape="line" className="activity-unknown" />
      </span>
    );
  }
  const count = (agent: string, span: number) =>
    activity?.find((each) => each.agent === agent)?.by_span[span] ?? 0;
  // A conversation active in several columns counts once in all.
  const total = (agent: string) => activity?.find((each) => each.agent === agent)?.in_spans ?? 0;
  const label = t.chartLabel(
    t.span(range),
    agents.map((agent) => t.agentCount(agent.name, total(agent.id))).join(t.listSeparator),
  );
  const totals = dailyTotals(activity, starts.length);
  const dailyDetail =
    range === "day" && hovered !== null
      ? t.chartLabel(
          formatSpan(range, starts[hovered] ?? 0, hovered === starts.length - 1, locale),
          agents.map((agent) => t.agentCount(agent.name, count(agent.id, hovered))).join(t.listSeparator),
        )
      : "";
  return (
    <>
      <span
        className="activity-chart"
        data-range={range}
        role="img"
        aria-label={label}
        onMouseLeave={() => setHovered(null)}
      >
        {starts.map((start, span) => (
          <span
            key={start}
            className="activity-column"
            data-hovered={hovered === span || undefined}
            onMouseEnter={() => setHovered(span)}
          >
            {range === "day" ? (
              <DailyStack
                agents={agents}
                count={(agent) => count(agent, span)}
                total={totals[span] ?? 0}
                max={max}
              />
            ) : (
              agents.map((agent) => {
                const value = count(agent.id, span);
                return (
                  <span
                    key={agent.id}
                    className="activity-cell"
                    data-agent={agent.id}
                    data-lit={value > 0 || undefined}
                    style={{ height: `${cellHeight(value, max)}px` }}
                  />
                );
              })
            )}
          </span>
        ))}
        {hovered !== null && (
          <span
            className="activity-card"
            aria-hidden="true"
            // Where the arrow points: the middle of the hovered column, as a share of the chart.
            style={{ "--column-middle": (hovered + 0.5) / starts.length } as CSSProperties}
          >
            <span className="activity-card-title">
              {formatSpan(range, starts[hovered] ?? 0, hovered === starts.length - 1, locale)}
            </span>
            {agents.map((agent) => {
              const value = count(agent.id, hovered);
              return (
                <span key={agent.id} className="activity-card-row">
                  <AgentDot agent={agent.id} small />
                  {agent.name}
                  <span className="activity-card-count" data-none={value === 0 || undefined}>
                    {t.conversations(value)}
                  </span>
                </span>
              );
            })}
          </span>
        )}
      </span>
      <ActivityAnnouncement detail={dailyDetail} />
    </>
  );
}
