import { useQuery } from "@tanstack/react-query";

import { useApi } from "../api";
import { defineMessages, useMessages } from "../lib/i18n";
import { hiddenProjectsQuery } from "../queries/projects";
import { archivedCountQuery } from "../queries/sessions";
import { useAgents } from "./agents";
import { EmptyState, SkeletonBlock, SkeletonRows } from "../shared/states";
import { SourcePlaces } from "./FirstRun";
import { SourceSetup } from "./SourceSetup";
import "./NoProjects.css";
import { ReadError } from "./ReadError";

const messages = defineMessages(
  {
    checking: "正在确认",
    cannotRead: "读不到对话",
    everyProjectHidden: "项目都已隐藏",
    everyProjectHiddenHint: "在「全部项目」最下面的「已隐藏的项目」里取消隐藏，它们就会回来。",
    everyConversationArchived: "对话都已归档",
    everyConversationArchivedHint: (count: number) =>
      `这里的 ${count} 个对话都已在它们的 Agent 里归档，默认不显示。在「全部项目」里勾选「显示已归档」就能看到。`,
    invite: "还没有找到对话",
    checkedLocations: "查看已检查的位置",
    inviteHint: (agents: string) => `${agents} 等 Agent 的对话会按项目自动出现在这里`,
    inviteHintAnyAgent: "Agent 的对话会按项目自动出现在这里",
    readingAgents: "正在读取 Agent",
    listSeparator: "、",
  },
  {
    checking: "Checking",
    cannotRead: "Can't read conversations",
    everyProjectHidden: "Every project is hidden",
    everyProjectHiddenHint:
      "Show them again from Hidden projects at the foot of All projects, and they come back.",
    everyConversationArchived: "Every conversation is archived",
    everyConversationArchivedHint: (count) =>
      count === 1
        ? "The one conversation here was archived in its agent, so it is hidden. Tick Show archived in All projects to see it."
        : `All ${count} conversations here were archived in their agents, so they are hidden. Tick Show archived in All projects to see them.`,
    invite: "No conversations found",
    checkedLocations: "See the locations Catch checked",
    inviteHint: (agents) => `Conversations in ${agents} and other agents show up here by project`,
    inviteHintAnyAgent: "Conversations with agents show up here by project",
    readingAgents: "Reading agents",
    listSeparator: ", ",
  },
);

/**
 * What a page says when a finished read left no project to show. Every project may be hidden, or
 * every conversation archived in its agent, which lists leave out; only when neither holds is there
 * nothing yet, and the design invites the user to their agent, with where Catch reads below.
 */
export function NoProjects() {
  const api = useApi();
  const t = useMessages(messages);
  const agentsRead = useAgents();
  const agents = agentsRead.data ?? [];
  const hidden = useQuery(hiddenProjectsQuery(api));
  // With no project shown and none hidden, every conversation counted here is an archived one.
  const archived = useQuery(archivedCountQuery(api, null, null));
  if (hidden.isPending || archived.isPending) return <SkeletonRows count={4} label={t.checking} />;
  if (hidden.data === undefined || archived.data === undefined) {
    const failed = hidden.data === undefined ? hidden : archived;
    return <ReadError title={t.cannotRead} error={failed.error} onRetry={() => failed.refetch()} />;
  }
  if (hidden.data.length > 0) {
    return <EmptyState title={t.everyProjectHidden}>{t.everyProjectHiddenHint}</EmptyState>;
  }
  if (archived.data.total > 0) {
    return (
      <EmptyState title={t.everyConversationArchived}>
        {t.everyConversationArchivedHint(archived.data.total)}
      </EmptyState>
    );
  }
  return (
    <section className="no-projects" aria-labelledby="no-projects-title">
      <span className="no-projects-marks" aria-hidden="true">
        <span data-mark="violet" />
        <span data-mark="blue" />
        <span data-mark="rose" />
      </span>
      <h2 id="no-projects-title" className="no-projects-title">
        {t.invite}
      </h2>
      <p className="no-projects-hint">
        {agentsRead.isPending ? (
          <SkeletonBlock shape="line" className="no-projects-hint-skeleton" label={t.readingAgents} />
        ) : agents.length > 0 ? (
          t.inviteHint(agents.map((agent) => agent.name).join(t.listSeparator))
        ) : (
          t.inviteHintAnyAgent
        )}
      </p>
      <SourceSetup />
      <details className="source-setup-places">
        <summary>{t.checkedLocations}</summary>
        <SourcePlaces />
      </details>
    </section>
  );
}
