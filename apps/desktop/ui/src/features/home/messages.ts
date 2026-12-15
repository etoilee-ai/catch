import { defineMessages } from "../../lib/i18n";
import type { Range } from "./spans";

export const messages = defineMessages(
  {
    headline: (projects: number, conversations: number) =>
      projects > 0
        ? `今天在 ${projects} 个项目里有 ${conversations} 个对话`
        : `今天有 ${conversations} 个对话`,
    noneToday: "今天还没有对话",
    syncFailedWhy: "同步没有完成，查看原因",
    lastStop: (when: string) => `上次停在${when}`,
    projects: "项目",
    range: "时间范围",
    projectActivity: "项目活动",
    summary: (span: string, conversations: number, artifacts: number) =>
      `${span} · ${conversations} 个对话 · ${artifacts} 份资料`,
    span: (range: Range) => ({ day: "近 14 天", week: "近 12 周", month: "近 12 个月" })[range],
    projectColumn: "项目",
    activityColumn: "活动趋势",
    conversationsColumn: "对话",
    artifactsColumn: "资料",
    lastColumn: "最近一次",
    unclassifiedPurpose: "没有项目目录的对话，在设置里可以归到某个项目",
    conversations: (count: number) => (count > 0 ? `${count} 个对话` : "没有"),
    chartLabel: (span: string, agents: string) => `${span}：${agents}`,
    projectChartKeys: "左右方向键查看每日各 Agent 的会话数；Esc 关闭提示卡；Enter 打开项目。",
    agentCount: (agent: string, count: number) => `${agent} ${count} 个对话`,
    listSeparator: "，",
    readingProjects: "正在读取项目",
    readingActivity: "正在读取活动",
    activityUnknown: "活动没有读到",
    cannotReadToday: "读不到今天的对话",
    cannotReadProjects: "读不到项目",
    cannotReadActivity: "读不到活动",
    cannotCountArtifacts: "数不了资料",
    retry: "重试",
    open: "打开",
    openConversation: (title: string) => `打开「${title}」`,
  },
  {
    headline: (projects, conversations) => {
      const talks = conversations === 1 ? "1 conversation" : `${conversations} conversations`;
      if (projects === 0) return `${talks} today`;
      return `${talks} in ${projects === 1 ? "1 project" : `${projects} projects`} today`;
    },
    noneToday: "No conversations today yet",
    syncFailedWhy: "Sync didn't finish. Show why",
    lastStop: (when) => `Last active ${when}`,
    projects: "Projects",
    range: "Time range",
    projectActivity: "Project activity",
    summary: (span, conversations, artifacts) =>
      `${span} · ${conversations} ${conversations === 1 ? "conversation" : "conversations"} · ${artifacts} ${artifacts === 1 ? "artifact" : "artifacts"}`,
    span: (range) => ({ day: "last 14 days", week: "last 12 weeks", month: "last 12 months" })[range],
    projectColumn: "Project",
    activityColumn: "Activity trend",
    conversationsColumn: "Chats",
    artifactsColumn: "Artifacts",
    lastColumn: "Last active",
    unclassifiedPurpose: "Conversations outside any project folder; settings can put them in a project",
    conversations: (count) =>
      count === 0 ? "None" : count === 1 ? "1 conversation" : `${count} conversations`,
    chartLabel: (span, agents) => `${span}: ${agents}`,
    projectChartKeys:
      "Use Left and Right arrows for daily counts by agent; Esc dismisses the card; Enter opens the project.",
    agentCount: (agent, count) => `${agent} ${count === 1 ? "1 conversation" : `${count} conversations`}`,
    listSeparator: ", ",
    readingProjects: "Reading projects",
    readingActivity: "Reading activity",
    activityUnknown: "Activity could not be read",
    cannotReadToday: "Can't read today's conversations",
    cannotReadProjects: "Can't read projects",
    cannotReadActivity: "Can't read activity",
    cannotCountArtifacts: "Can't count artifacts",
    retry: "Retry",
    open: "Open",
    openConversation: (title) => `Open "${title}"`,
  },
);
