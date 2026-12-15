import { defineMessages } from "../../lib/i18n";

const plural = (count: number, one: string, other: string) => `${count} ${count === 1 ? one : other}`;

export const messages = defineMessages(
  {
    unreadSummary: (agents: string[], count: number) =>
      `${agents.join("、")} 有 ${count} 处读不了，已读到的会话照常显示。`,
    viewUnread: "查看",
    stalled: (step: string, minutes: number, editsWaiting: boolean) =>
      `同步卡在“${step}”这一步，已经 ${minutes} 分钟。请确认会话和项目所在的磁盘或文件夹能打开；一直没有进展就退出 Catch 再重新打开。${editsWaiting ? "你的修改会在这一步结束后保存。" : ""}`,
    stageOpen: "打开 Catch 的数据",
    stageDiscover: (agent: string | null) => (agent === null ? "查找会话文件" : `查找 ${agent} 的会话文件`),
    stageRead: (agent: string | null) => (agent === null ? "读取会话文件" : `读取 ${agent} 的会话文件`),
    stageIndex: "整理读到的会话",
    stageGroup: "按项目归组对话",
    stageDocuments: "查找 Agent 写的资料",
    stageBackup: "备份 Catch 的数据",
    stageEdits: "保存你的修改",
    watchPaused: "实时更新已暂停：新内容改由定时检查读入，会晚一些出现；Catch 会在每次检查时重试。",
    watchPathPaused:
      "部分目录的实时更新已暂停：这些目录的新内容改由定时检查读入，会晚一些出现；Catch 会在每次检查时重试。",
  },
  {
    unreadSummary: (agents, count) =>
      `${agents.join(", ")}: Catch can’t read ${plural(count, "place", "places")}. Sessions already read still show.`,
    viewUnread: "View",
    stalled: (step, minutes, editsWaiting) =>
      `Sync has been stuck ${step} for ${plural(minutes, "minute", "minutes")}. Check that the drive or folder with your sessions and projects can be opened; if nothing changes, quit Catch and open it again.${editsWaiting ? " Your changes are saved once this step ends." : ""}`,
    stageOpen: "opening Catch’s data",
    stageDiscover: (agent) => (agent === null ? "finding session files" : `finding ${agent}’s session files`),
    stageRead: (agent) => (agent === null ? "reading session files" : `reading ${agent}’s session files`),
    stageIndex: "indexing the sessions read",
    stageGroup: "grouping conversations into projects",
    stageDocuments: "finding documents agents wrote",
    stageBackup: "backing up Catch’s data",
    stageEdits: "saving your changes",
    watchPaused:
      "Live updates are paused: new content comes in with the periodic check, a little later; Catch retries at every check.",
    watchPathPaused:
      "Live updates are paused for some directories: their new content comes in with the periodic check, a little later; Catch retries at every check.",
  },
);
