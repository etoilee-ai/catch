import type { AgentActivity, ProjectActivity } from "../../api";
import type { Range } from "./spans";

/** A day's active conversations across every Agent, not the range's deduplicated total. */
export function dailyTotals(activity: readonly AgentActivity[] | undefined, spans: number): number[] {
  return Array.from({ length: spans }, (_, span) =>
    (activity ?? []).reduce((sum, agent) => sum + (agent.by_span[span] ?? 0), 0),
  );
}

/** All rows share a scale, using stacked daily totals or individual weekly and monthly cells. */
export function activityScale(
  range: Range,
  projects: readonly ProjectActivity[] | undefined,
  spans: number,
): number {
  const activities = (projects ?? []).map((project) => project.agents);
  return Math.max(
    0,
    ...(range === "day"
      ? activities.flatMap((activity) => dailyTotals(activity, spans))
      : activities.flatMap((activity) => activity.flatMap((agent) => agent.by_span))),
  );
}
