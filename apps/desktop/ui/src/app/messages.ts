import { defineMessages } from "../lib/i18n";
import type { AgentsState } from "./agentsState";

type Files = { done: number; total: number } | null;

const readingZh = (files: Files) => (files === null ? "读取中…" : `读取中 ${files.done}/${files.total}`);
const readingEn = (files: Files) => (files === null ? "Reading…" : `Reading ${files.done}/${files.total}`);
type Progress = NonNullable<Files>;

/** The frame's own text: the rail, the settings rail and the rail's Agent entry. */
export const messages = defineMessages(
  {
    pages: "页面",
    openingCatch: "正在打开 Catch",
    readingLocalSettings: "正在读取本机设置…",
    cannotReadStartup: "读不到本机设置",
    continueStartup: "继续进入 Catch",
    samplePreview: "浏览器预览 · 示例数据",
    withCount: (label: string, count: number) => `${label}（${count}）`,
    samplePreviewTitle: "示例数据",
    dismissSamplePreview: "关闭提示",
    home: "首页",
    projects: "项目",
    allProjects: "全部项目",
    unclassified: "未归类",
    artifacts: "资料",
    prompts: "我的提示词",
    backToPrompts: "返回我的提示词",
    backToSearch: "返回搜索结果",
    backToArtifacts: "返回资料",
    search: "搜索",
    settings: "设置",
    settingsWithUpdate: "设置，有未读更新",
    back: "返回",
    settingsSections: "设置的分类",
    sourcesAndProjects: "来源与项目",
    commandLine: "会话复用",
    data: "我的数据",
    general: "通用",
    unreadUpdate: "有未读更新",
    updateAvailable: (version: string) => `新版本 v${version} 可用`,
    updateDownloading: (version: string) => `正在下载 v${version}`,
    updateReady: (version: string) => `重启更新 · v${version}`,
    updateFailed: (version: string) => `更新未完成 · v${version}`,
    updateNotes: "更新说明",
    agentCount: (count: number) => `${count} 个 Agent`,
    readingAgents: "正在读取 Agent",
    readingProjects: "正在读取项目",
    agentsAria: (count: number, state: AgentsState) => {
      const agents = `读取 ${count} 个 Agent`;
      switch (state.kind) {
        case "reading":
          return `${agents}，${readingZh(state.files)}`;
        case "reindexing":
          return `${agents}，重新整理读过的会话 ${state.files.done}/${state.files.total}`;
        case "waiting":
          return `${agents}，等 catch sync 写完再同步`;
        case "healthFailed":
          return `${agents}，读不到它们现在的状态`;
        case "unknown":
          return agents;
        case "attention":
          return `${agents}，有 ${state.count} 个需要处理`;
        case "incomplete":
          return `${agents}，有内容没读到`;
        case "failed":
          return `${agents}，上次同步没有完成`;
        case "synced":
          return `${agents}，都已同步`;
      }
    },
    readAgents: "读取的 Agent",
    syncFailed: "同步未完成",
    syncFailureHint: "新内容可能暂未显示",
    syncDetailsInSettings: "点击在设置里查看同步详情",
    agentSynced: "已同步",
    agentNotSynced: "还没同步完",
    agentSyncedJustNow: "刚刚同步",
    agentNoConversations: "还没有对话",
    agentUnreadable: (count: number) => `${count} 个记录读不了`,
    manageInSettings: "点击在设置里管理",
    cannotReadStatus: "读不到各 Agent 的状态",
    cannotRefreshStatus: "状态没能刷新，上面是上次读到的",
    retryInSettings: "点击到设置里再试一次",
    reading: readingZh,
    reindexing: (files: Progress) => `整理中 ${files.done}/${files.total}`,
    reindexingNote: "正在重新整理读过的会话。新对话已经先显示；整理完之前，其他对话按之前读到的显示。",
    waitingForCli: "等 catch sync",
    waitingForCliNote: "catch sync 正在写入，写完后 Catch 接着同步。",
    cannotRememberEntry: "没能记下你已进入 Catch，下次打开还会先显示引导",
    retry: "重试",
  },
  {
    pages: "Pages",
    openingCatch: "Opening Catch",
    readingLocalSettings: "Reading local settings…",
    cannotReadStartup: "Couldn’t read local settings",
    continueStartup: "Continue into Catch",
    samplePreview: "Browser preview · Sample data",
    withCount: (label, count) => `${label} (${count})`,
    samplePreviewTitle: "Sample data",
    dismissSamplePreview: "Dismiss notice",
    home: "Home",
    projects: "Projects",
    allProjects: "All projects",
    unclassified: "Unclassified",
    artifacts: "Artifacts",
    prompts: "My prompts",
    backToPrompts: "Back to My prompts",
    backToSearch: "Back to search results",
    backToArtifacts: "Back to Artifacts",
    search: "Search",
    settings: "Settings",
    settingsWithUpdate: "Settings, unread update",
    back: "Back",
    settingsSections: "Settings sections",
    sourcesAndProjects: "Sources and projects",
    commandLine: "Reuse conversations",
    data: "My data",
    general: "General",
    unreadUpdate: "Unread update",
    updateAvailable: (version: string) => `v${version} is available`,
    updateDownloading: (version: string) => `Downloading v${version}`,
    updateReady: (version: string) => `Restart to update · v${version}`,
    updateFailed: (version: string) => `Update incomplete · v${version}`,
    updateNotes: "Release notes",
    agentCount: (count) => (count === 1 ? "1 agent" : `${count} agents`),
    readingAgents: "Reading agents",
    readingProjects: "Reading projects",
    agentsAria: (count, state) => {
      const agents = `Reading ${count} ${count === 1 ? "agent" : "agents"}`;
      switch (state.kind) {
        case "reading":
          return `${agents}, ${readingEn(state.files)}`;
        case "reindexing":
          return `${agents}, indexing the sessions read before again, ${state.files.done} of ${state.files.total}`;
        case "waiting":
          return `${agents}, waiting for catch sync to finish`;
        case "healthFailed":
          return `${agents}, their current status could not be read`;
        case "unknown":
          return agents;
        case "attention":
          return `${agents}, ${state.count} need attention`;
        case "incomplete":
          return `${agents}, some content could not be read`;
        case "failed":
          return `${agents}, the last sync did not finish`;
        case "synced":
          return `${agents}, all synced`;
      }
    },
    readAgents: "Agents Catch reads",
    agentSynced: "Synced",
    agentNotSynced: "Not fully synced yet",
    agentSyncedJustNow: "Synced just now",
    agentNoConversations: "No conversations yet",
    agentUnreadable: (count) => (count === 1 ? "1 record unreadable" : `${count} records unreadable`),
    syncFailed: "Sync incomplete",
    syncFailureHint: "New content may be missing",
    syncDetailsInSettings: "Click to view sync details in settings",
    manageInSettings: "Click to manage in settings",
    cannotReadStatus: "Can't read the agents' status",
    cannotRefreshStatus: "The status could not be refreshed; above is what was read last",
    retryInSettings: "Click to try again in settings",
    reading: readingEn,
    reindexing: (files) => `Indexing ${files.done}/${files.total}`,
    reindexingNote:
      "Catch is indexing the sessions it read before again. New conversations already show; until it finishes, the others show as they were read before.",
    waitingForCli: "Waiting for catch sync",
    waitingForCliNote: "catch sync is writing; Catch syncs again once it finishes.",
    cannotRememberEntry: "Couldn't remember that you entered Catch, so the welcome shows again next time",
    retry: "Retry",
  },
);
