import type { ArchivedHistory, HistoryIssue, HistoryNotice } from "@catch/bindings";

import { defineMessages, type Locale } from "../lib/i18n";

const messages = defineMessages(
  {
    outputChanged: "原始输出不可用或已更改。重新打开历史记录后再试。",
    conversationRemoved: "会话已不在索引中。重新读取项目后再试。",
    adapterUnavailable: (agent: string) => `无法读取 ${agent} 的历史记录。`,
    readLimit: "历史记录容量超限，超过 32 MiB 的显示预算。请在原 Agent 中查看。",
    branchDetached: "子会话已不再关联到原会话。请回到原会话。",
    sourceMissing: "Agent 的原始记录已丢失，工具输出无法恢复。先显示 Catch 已存下的内容。",
    sourceUnreadable: "无法读取原始记录。先显示 Catch 已存下的内容。",
    sourcePermissionDenied: "读取原始记录的权限不足，请检查文件访问权限。先显示 Catch 已存下的内容。",
    branchChanged: "子会话的原始记录已变化。先显示 Catch 已存下的内容。",
    replay: "现在显示 Agent 恢复的会话记录。",
    replayLimit: "历史记录容量超限，本次连接无法容纳这些条目。可在原 Agent 中查看完整记录。",
  },
  {
    outputChanged:
      "Original output is unavailable or changed. Reopen the history to refresh its source records.",
    conversationRemoved: "The conversation is no longer indexed. Refresh the project and try again.",
    adapterUnavailable: (agent) => `The history reader for ${agent} is unavailable.`,
    readLimit: "History exceeds the 32 MiB display budget. View it in the original agent.",
    branchDetached: "This child conversation is no longer linked. Return to the parent conversation.",
    sourceMissing:
      "The agent’s source file is gone, so tool output cannot be recovered. Showing what Catch saved.",
    sourceUnreadable: "Could not read the original records. Showing what Catch saved.",
    sourcePermissionDenied:
      "Permission to read the original records was denied; check file access permissions. Showing what Catch saved.",
    branchChanged: "The child conversation’s source has changed. Showing what Catch saved.",
    replay: "Showing the agent’s replay instead of the recorded history.",
    replayLimit:
      "Recorded history exceeds this connection’s remaining capacity. View the full history in the original agent.",
  },
);

export function historyIssueText(issue: HistoryIssue, locale: Locale): string {
  const t = messages[locale];
  switch (issue.code) {
    case "output_changed":
      return t.outputChanged;
    case "conversation_removed":
      return t.conversationRemoved;
    case "adapter_unavailable":
      return t.adapterUnavailable(issue.agent);
    case "read_limit":
      return t.readLimit;
    case "branch_detached":
      return t.branchDetached;
  }
  return issue satisfies never;
}

function archivedHistoryText(reason: ArchivedHistory, locale: Locale): string {
  const t = messages[locale];
  switch (reason.code) {
    case "source_missing":
      return t.sourceMissing;
    case "source_unreadable":
      return t.sourceUnreadable;
    case "source_permission_denied":
      return t.sourcePermissionDenied;
    case "branch_changed":
      return t.branchChanged;
  }
  return reason satisfies never;
}

export function historyNoticeText(notice: HistoryNotice, locale: Locale): string {
  const t = messages[locale];
  switch (notice.kind) {
    case "archive":
      return archivedHistoryText(notice.reason, locale);
    case "replay":
      return `${historyIssueText(notice.reason, locale)} ${t.replay}`;
    case "replay_limit":
      return [notice.archived && archivedHistoryText(notice.archived, locale), t.replayLimit, t.replay]
        .filter(Boolean)
        .join(" ");
  }
  return notice satisfies never;
}

/** Why the original records could not be read, in the reader's own words, for 「详情」. */
export function historyNoticeDetail(notice: HistoryNotice): string | null {
  const archived =
    notice.kind === "archive" ? notice.reason : notice.kind === "replay_limit" ? notice.archived : null;
  return archived?.code === "source_unreadable" || archived?.code === "source_permission_denied"
    ? archived.detail
    : null;
}
