import type { FolderAccessState } from "../../api";
import { defineMessages } from "../../lib/i18n";

const plural = (count: number, one: string, other: string) => `${count} ${count === 1 ? one : other}`;

export const messages = defineMessages(
  {
    sourcesAndProjects: "来源与项目",
    readOnlyPromise: "只读取本机记录，不修改，对话内容留在本机",
    agents: "Agent",
    readingSources: "正在读取来源",
    cannotReadSources: "读不到来源的状态",
    cannotRefreshSources: "来源的状态没能刷新，下面是上次读到的",
    cannotReadLocations: "读不到各 Agent 的会话目录",
    cannotRefreshLocations: "会话目录没能刷新，下面是上次读到的",
    sessions: (count: number) => `${count} 个会话`,
    noSessionsYet: "还没有找到会话",
    syncedJustNow: "刚刚同步",
    syncing: "正在同步",
    syncingSince: (when: string) => `正在同步（上次：${when}）`,
    justNow: "刚刚",
    notReadInFull: "还没完整读过一次",
    unreadableLink: (count: number) => `${count} 个记录读不了 ›`,
    unreadableTitle: (agent: string, count: number) => `${agent} · ${count} 个记录读不了`,
    unaffected: (count: number) => `其余 ${count} 个不受影响。`,
    placeMissing: (path: string) => `${path}（这台电脑上没有）`,
    placeUnreadable: (path: string) => `${path}（读不到）`,
    retry: "重试",
    viewDiagnostics: "查看诊断信息",
    copyDiagnostics: "复制诊断信息",
    diagnostics: "诊断信息",
    closeDiagnostics: "关闭诊断信息",
    diagnosticsHint: "仅在本机生成。复制内容与下方预览一致，不含路径、账号标识或对话。",
    readingDiagnostics: "正在生成诊断信息",
    cannotReadDiagnostics: "生成不了诊断信息",
    cannotCopy: "没能复制",
    excludedDirs: "不读取的目录",
    protectedFolders: "受 macOS 保护的文件夹",
    cannotReadProtectedFolders: "读不到哪些项目在受保护的文件夹里",
    protectedFoldersHint: "只列出有项目或 Agent 写过文件的文件夹；授权对整个文件夹生效",
    writtenFilesOnly: "没有项目，只有 Agent 写到这里的文件",
    listSeparator: "、",
    folderState: (state: FolderAccessState) =>
      ({ allowed: "已允许", not_requested: "还没有请求", denied: "macOS 未允许" })[state],
    readingExcludedDirs: "正在读取排除的目录",
    cannotReadExcludedDirs: "读不到排除的目录",
    cannotRefreshExcludedDirs: "排除的目录没能刷新，下面是上次读到的",
    noExcludedDirs: "还没有排除任何目录",
    add: "添加",
    pickTitle: "选择不读取的目录",
    cannotPick: "打不开选择目录的窗口",
    counting: "正在数这个目录里的会话",
    cannotCount: "数不出这个目录里的会话",
    cannotCheckDamaged: (reason: string | null) =>
      `查不了恢复备份时保留的损坏数据文件（Catch 数据目录里的 damaged 文件夹）。请确认 Catch 能读取它的数据目录后再试。${reason === null ? "" : `原因：${reason}`}`,
    confirmTitle: (dir: string) => `不再读取 ${dir}？`,
    confirmBody: (count: number) =>
      `将从 Catch 删除在这里及其子目录发起的 ${count} 个会话。无法恢复；Agent 自己的会话文件不受影响。`,
    confirmDamaged: "恢复备份时保留的损坏数据文件也会一并删除，其中可能有其他项目的对话。",
    copyScope: (files: number, backups: number) =>
      "另将删除 " +
      files +
      " 份未修改的 Markdown 副本和所有项目的 " +
      backups +
      " 份自动备份。项目文件、手写批注和无关文件会保留。",
    exclude: "排除并删除",
    cancel: "取消",
    excluding: (dir: string) => `正在排除 ${dir}`,
    removing: (dir: string) => `正在移除 ${dir}`,
    cannotExclude: (dir: string) => `没能排除 ${dir}`,
    excluded: (dir: string, count: number) => `已不再读取 ${dir}，删除了 ${count} 个会话`,
    remove: "移除",
    removeDir: (dir: string) => `移除 ${dir}`,
    cannotRemove: "没能移除",
  },
  {
    sourcesAndProjects: "Sources and projects",
    readOnlyPromise:
      "Reads records on this computer only; never changes them, and keeps your conversations here",
    agents: "Agents",
    readingSources: "Reading sources",
    cannotReadSources: "Can't read the sources' status",
    cannotRefreshSources: "Couldn't refresh the sources' status; showing what was last read",
    cannotReadLocations: "Can't read where the agents keep their sessions",
    cannotRefreshLocations:
      "Couldn't refresh where the agents keep their sessions; showing what was last read",
    sessions: (count) => plural(count, "session", "sessions"),
    noSessionsYet: "No sessions found yet",
    syncedJustNow: "Synced just now",
    syncing: "Syncing",
    syncingSince: (when) => `Syncing (last: ${when})`,
    justNow: "just now",
    notReadInFull: "Not read in full yet",
    unreadableLink: (count) => `${plural(count, "record", "records")} can't be read ›`,
    unreadableTitle: (agent, count) => `${agent} · ${plural(count, "record", "records")} can't be read`,
    unaffected: (count) => `The other ${count} are not affected.`,
    placeMissing: (path) => `${path} (not on this computer)`,
    placeUnreadable: (path) => `${path} (can't read)`,
    retry: "Retry",
    viewDiagnostics: "View diagnostics",
    copyDiagnostics: "Copy diagnostics",
    diagnostics: "Diagnostics",
    closeDiagnostics: "Close diagnostics",
    diagnosticsHint:
      "Generated locally. The copy matches this preview and excludes paths, account identifiers and conversations.",
    readingDiagnostics: "Writing diagnostics",
    cannotReadDiagnostics: "Can't write diagnostics",
    cannotCopy: "Could not copy",
    excludedDirs: "Directories not read",
    protectedFolders: "Folders macOS protects",
    cannotReadProtectedFolders: "Can't read which projects are in protected folders",
    protectedFoldersHint:
      "Only folders with projects or files agents wrote are listed; access covers the whole folder",
    writtenFilesOnly: "No projects, only files agents wrote here",
    listSeparator: ", ",
    folderState: (state) =>
      ({ allowed: "Allowed", not_requested: "Not asked yet", denied: "Not allowed by macOS" })[state],
    readingExcludedDirs: "Reading the excluded directories",
    cannotReadExcludedDirs: "Can't read the excluded directories",
    cannotRefreshExcludedDirs: "Couldn't refresh the excluded directories; showing what was last read",
    noExcludedDirs: "No directories excluded yet",
    add: "Add",
    pickTitle: "Choose a directory not to read",
    cannotPick: "Couldn't open the folder picker",
    counting: "Counting this directory's sessions",
    cannotCount: "Couldn't count this directory's sessions",
    cannotCheckDamaged: (reason) =>
      `Couldn't check the damaged data files kept when a backup was restored (the damaged folder in Catch's data directory). Make sure Catch can read its data directory, then try again.${reason === null ? "" : ` Reason: ${reason}`}`,
    confirmTitle: (dir) => `Stop reading ${dir}?`,
    confirmBody: (count) =>
      `Catch will delete the ${plural(count, "session", "sessions")} started here or below. This can't be undone; the agents' own session files are not affected.`,
    confirmDamaged:
      "The damaged data files kept when a backup was restored are deleted too; they may hold other projects' conversations.",
    copyScope: (files, backups) =>
      "Also deletes unedited Markdown copies (" +
      files +
      ") and automatic backups across all projects (" +
      backups +
      "). Project files, edited notes and unrelated files stay in place.",
    exclude: "Exclude and delete",
    cancel: "Cancel",
    excluding: (dir) => `Excluding ${dir}`,
    removing: (dir) => `Removing ${dir}`,
    cannotExclude: (dir) => `Couldn't exclude ${dir}`,
    excluded: (dir, count) => `No longer reading ${dir}; deleted ${plural(count, "session", "sessions")}`,
    remove: "Remove",
    removeDir: (dir) => `Remove ${dir}`,
    cannotRemove: "Couldn't remove it",
  },
);
