import { chatIssueDetail, chatIssueText } from "./chat-issues";
import { chatSetupErrorDetail, chatSetupErrorText } from "./chat-setup-errors";
import { engineIssueText, isolatedText } from "./engine-errors";
import { historyIssueText } from "./history-errors";
import type {
  ChatCapability_Serialize,
  ReadProblem,
  ShutdownError,
  SyncFailure,
  Unread,
  WriteRefusal,
} from "@catch/bindings";

import { defineMessages, type Locale } from "../lib/i18n";
import type { CommandError } from "./api";
import { fileReferenceError } from "./file-reference-errors";
import { storeFailureDetail, storeFailureDiskFull, storeFailureText } from "./store-errors";
import { sourceDirectoryIssueText } from "./source-directory-errors";

/**
 * The words for what the shell reports as codes. The failing system's own technical text (an OS,
 * SQLite or Git error) is never part of the sentence: `errorDetail` returns it, as it came, for
 * 「详情」.
 */
const messages = defineMessages(
  {
    detailChanged: "输出已更新，请待消息刷新后重试。",
    stopping: "Catch 正在准备更新，已停止接收新操作。请完成安装，或重新打开 Catch 后再试。",
    exitUnconfirmed: "未能确认后台已退出，尚未安装更新。请稍后重试安装；若仍失败，请退出并重新打开 Catch。",
    syncStopped: "Catch 的同步停止了，这次修改没有写入。重新打开 Catch 后再试。",
    editSyncPaused: "Catch 的同步已暂停，这次修改没有写入。点重试重新开始同步后再改。",
    syncPaused: "Catch 的同步接连几次意外中断，已暂停。点重试重新开始；如果还是中断，请重新打开 Catch。",
    writerBusy: "catch sync 正在写入数据，等它结束后再改。",
    storeFailed: (reason: string) => `Catch 打不开自己的数据，改不了：${reason}`,
    opening: "Catch 还在打开自己的数据，稍后再改。",
    noRecovery: "现在没有可以进行的修复或回退。",
    noDataYet: "Catch 还在读取会话。等同步完成后再试。",
    chatDirectory: "无法打开这次对话的工作目录。请选择另一个目录后再试。",
    workerFailed: "后台任务未能完成。请重试。",
    gitIo: "无法运行 Git。请确认已安装 Git 后再试。",
    gitExited: "Git 命令没有成功。请重试。",
    updateCheckFailed: "没能检查更新。请检查网络后再试。",
    fileIo: (path: string) => `无法读写 ${path}。请检查它是否存在、能否访问后再试。`,
    fileNotListed: (path: string) => `Catch 当前的文件列表中没有 ${path}。请重新读取列表。`,
    launcherExited: (program: string, status: string) => `${program} 异常退出（${status}）。`,
    privacySettingsUnavailable: "此操作仅适用于 macOS。",
    missingFile: (path: string) => `${path} 已移动或删除。`,
    notOpenable: (path: string) => `Catch 无法打开 ${path}。可以改为显示文件所在的文件夹。`,
    projectNotListed: (path: string) => `${path} 已不在 Catch 的项目列表中。请重新读取列表。`,
    skillNoConfigDirectory: (path: string) => `${path} 不存在。先运行一次这个 Agent，再安装。`,
    skillFolderTaken: (path: string) => `${path} 不是 Catch 写的，Catch 不会改动它。移走它后再安装。`,
    skillUnknownAgent: "Catch 不读取这个 Agent。",
    terminalCommandNotIncluded: "这个版本的 Catch 没有带命令行工具。",
    terminalCommandChanged: (path: string) => `${path} 在读取之后变了，Catch 没有改动它。`,
    unexpected: "这次操作未能完成。请重试。",
    failedBecause: (what: string, reason: string) => `${what}：${reason}`,
    failedRetry: (what: string) => `${what}。请重试。`,
    chatUnavailable: "现在没法用这个 Agent 对话。请重试；如果还是不行，重新打开 Catch。",
    notAllowed: "macOS 没有允许 Catch 读取这个位置，可以在系统设置的「文件与文件夹」里打开。",
    unread: (path: string, agent: string) => `无法读取 ${path}（${agent}）`,
    unreadIsolated: (path: string, agent: string, why: string) => `无法读取 ${path}（${agent}）：${why}`,
    unreadCount: (count: number) => `（共 ${count} 处读取失败）`,
    unreadQuarantined: "部分文件已隔离。修复文件或更新 Catch 后，点击重试或重新扫描。",
    unreadRetried: "请检查 Catch 能否读取这些位置，Catch 会在下次同步时重试。",
    unreadAdvice: (problem: string, advice: string[]) =>
      advice.length > 0 ? `${problem}。${advice.join("")}` : problem,
  },
  {
    detailChanged: "Output changed. Wait for the messages to refresh, then retry.",
    stopping:
      "Catch is preparing an update and no longer takes new actions. Finish the installation, or reopen Catch and try again.",
    exitUnconfirmed:
      "Couldn’t confirm that the background work exited, so the update hasn’t been installed. Try installing again shortly; if it still fails, quit and reopen Catch.",
    syncStopped: "Catch’s sync stopped, so this change wasn’t saved. Reopen Catch and try again.",
    editSyncPaused:
      "Catch’s sync is paused, so this change wasn’t saved. Retry the sync, then make the change again.",
    syncPaused:
      "Catch’s sync stopped unexpectedly several times in a row and is paused. Retry to start it again; if it keeps stopping, reopen Catch.",
    writerBusy: "catch sync is writing data. Make the change once it’s done.",
    storeFailed: (reason) => `Catch can’t open its own data, so nothing can be changed: ${reason}`,
    opening: "Catch is still opening its data. Try again in a moment.",
    noRecovery: "There’s nothing to repair or go back to right now.",
    noDataYet: "Catch is still reading conversations. Try again once the sync finishes.",
    chatDirectory:
      "The conversation’s working directory is unavailable. Choose another directory and try again.",
    workerFailed: "The background task couldn’t finish. Try again.",
    gitIo: "Couldn’t run Git. Make sure Git is installed, then try again.",
    gitExited: "The Git command didn’t succeed. Try again.",
    updateCheckFailed: "Couldn’t check for updates. Check the network and try again.",
    fileIo: (path) =>
      `Couldn’t read or write ${path}. Check that it exists and can be opened, then try again.`,
    fileNotListed: (path) => `${path} isn’t in Catch’s file list. Reload the list.`,
    launcherExited: (program, status) => `${program} exited unsuccessfully (${status}).`,
    privacySettingsUnavailable: "This action is only available on macOS.",
    missingFile: (path) => `${path} was moved or deleted.`,
    notOpenable: (path) => `Catch can’t open ${path}. You can show it in its folder.`,
    projectNotListed: (path) => `${path} is no longer in Catch’s project list. Reload the list.`,
    skillNoConfigDirectory: (path) => `${path} doesn’t exist. Run the agent once, then install.`,
    skillFolderTaken: (path) =>
      `${path} wasn’t written by Catch, so Catch leaves it alone. Move it, then install.`,
    skillUnknownAgent: "Catch doesn’t read this agent.",
    terminalCommandNotIncluded: "This version of Catch doesn’t include its command.",
    terminalCommandChanged: (path) => `${path} changed after it was read, so Catch left it alone.`,
    unexpected: "The action couldn’t finish. Try again.",
    failedBecause: (what, reason) => `${what}: ${reason}`,
    failedRetry: (what) => `${what}. Try again.`,
    chatUnavailable: "This agent can’t chat right now. Try again; if it still fails, reopen Catch.",
    notAllowed:
      "macOS hasn’t allowed Catch to read here. You can turn it on in System Settings under Files and Folders.",
    unread: (path, agent) => `Couldn’t read ${path} (${agent})`,
    unreadIsolated: (path, agent, why) => `Couldn’t read ${path} (${agent}): ${why}`,
    unreadCount: (count) => ` (${count} reads failed)`,
    unreadQuarantined: "Some files were isolated. Fix them or update Catch, then retry or rescan.",
    unreadRetried: "Check that Catch can read these locations; Catch tries again at the next sync.",
    unreadAdvice: (problem, advice) => (advice.length > 0 ? `${problem}. ${advice.join(" ")}` : problem),
  },
);

export function shutdownText(reason: ShutdownError, locale: Locale): string {
  const t = messages[locale];
  return reason === "stopping" ? t.stopping : t.exitUnconfirmed;
}

/**
 * Why native chat with an agent is unavailable, in the UI language. A `reason` without a code gets a
 * generic sentence, and its text goes to `capabilityDetail`. Null when nothing says why.
 */
export function capabilityProblem(capability: ChatCapability_Serialize | undefined, locale: Locale) {
  if (capability?.shutdown) return shutdownText(capability.shutdown, locale);
  if (capability?.setup_failure) return chatSetupErrorText(capability.setup_failure, locale);
  return capability?.reason ? messages[locale].chatUnavailable : null;
}

/** The system's own words behind `capabilityProblem`, for 「详情」. */
export function capabilityDetail(capability: ChatCapability_Serialize | undefined): string | null {
  const failure = capability?.setup_failure;
  if (failure) return chatSetupErrorDetail(failure);
  return capability?.reason ?? null;
}

export function syncFailureText(reason: SyncFailure, locale: Locale): string {
  const t = messages[locale];
  switch (reason.code) {
    case "store":
      return storeFailureText(reason.reason, locale);
    case "engine":
      return engineIssueText(reason.reason, locale);
    case "stopping":
      return t.stopping;
    case "stopped":
      return t.syncPaused;
  }
  return reason satisfies never;
}

/**
 * What failed and, when Catch has words for the cause, why. A failure only the system's words
 * explain asks for another try instead of nesting the generic sentence; `errorDetail` keeps those
 * words for 「详情」.
 */
export function failureSentence(what: string, error: unknown, locale: Locale): string {
  const t = messages[locale];
  const reason = knownErrorMessage(error, locale);
  return reason === null ? t.failedRetry(what) : t.failedBecause(what, reason);
}

/** The system's words behind a read problem, for 「详情」; Catch's own codes have none. */
export function readProblemDetail(problem: ReadProblem): string | null {
  return problem.code === "system" ? problem.detail : null;
}

/** What a sync could not read, and what the user can do about it; its system words are 「详情」. */
export function unreadText(unread: Unread, locale: Locale): string {
  const t = messages[locale];
  const first =
    unread.problem.code === "isolated"
      ? t.unreadIsolated(unread.path, unread.agent, isolatedText(unread.problem.reason, locale))
      : t.unread(unread.path, unread.agent);
  const problem = first + (unread.count > 1 ? t.unreadCount(unread.count) : "");
  const advice = [
    ...(unread.quarantined ? [t.unreadQuarantined] : []),
    ...(unread.retried ? [t.unreadRetried] : []),
  ];
  return t.unreadAdvice(problem, advice);
}

function refusalText(reason: WriteRefusal, locale: Locale): string {
  const t = messages[locale];
  switch (reason.code) {
    case "writer_busy":
      return t.writerBusy;
    case "store_failed":
      return t.storeFailed(syncFailureText(reason.reason, locale));
    case "opening":
      return t.opening;
    case "sync_stopped":
      return t.syncStopped;
    case "sync_paused":
      return t.editSyncPaused;
  }
}

function commandMessage(command: CommandError, locale: Locale): string | undefined {
  const t = messages[locale];
  switch (command.kind) {
    case "failed":
    case "chat_json":
    case "chat_path":
      // Only the system's own text says what went wrong: no words of Catch's own.
      return undefined;
    case "worker_failed":
      return t.workerFailed;
    case "engine":
      return engineIssueText(command.reason, locale);
    case "update_check_failed":
      return t.updateCheckFailed;
    case "chat_git_exited":
      return t.gitExited;
    case "chat_git_io":
      return t.gitIo;
    case "file_not_listed":
      return t.fileNotListed(command.path);
    case "file_io":
      return t.fileIo(command.path);
    case "launcher_exited":
      return t.launcherExited(command.program, command.status);
    case "privacy_settings_unavailable":
      return t.privacySettingsUnavailable;
    case "store":
      return storeFailureText(command.reason, locale);
    case "source_directory":
      return sourceDirectoryIssueText(command.reason, locale);
    case "no_data_yet":
      return t.noDataYet;
    case "sync_failed":
      return syncFailureText(command.reason, locale);
    case "sources_unread":
      return unreadText(command.unread, locale);
    case "write_refused":
      return refusalText(command.reason, locale);
    case "no_recovery":
      return t.noRecovery;
    case "file_not_allowed":
      return t.notAllowed;
    case "file_missing":
      return t.missingFile(command.path);
    case "not_openable":
      return t.notOpenable(command.path);
    case "project_not_listed":
      return t.projectNotListed(command.path);
    case "chat_directory":
      return t.chatDirectory;
    case "shutdown":
      return shutdownText(command.reason, locale);
    case "chat_detail_changed":
      return messages[locale].detailChanged;
    case "chat_issue":
      return chatIssueText(command.reason, locale);
    case "chat_setup":
      return chatSetupErrorText(command.reason, locale);
    case "history":
      return historyIssueText(command.reason, locale);
    case "chat_reference":
      return fileReferenceError(command.reason, locale);
    case "skill_no_config_directory":
      return t.skillNoConfigDirectory(command.path);
    case "skill_folder_taken":
      return t.skillFolderTaken(command.path);
    case "skill_unknown_agent":
      return t.skillUnknownAgent;
    case "skill_failed":
    case "terminal_command_failed":
      return t.fileIo(command.path);
    case "terminal_command_not_included":
      return t.terminalCommandNotIncluded;
    case "terminal_command_changed":
      return t.terminalCommandChanged(command.path);
  }
  command satisfies never;
  return undefined;
}

/**
 * Gives any rejected call a readable reason in the UI language. A bare string is the UI's own words
 * (a component rejects with a message from its table); a thrown error's message is not, and only
 * reaches the user through `errorDetail`.
 */
export function errorMessage(error: unknown, locale: Locale): string {
  return knownErrorMessage(error, locale) ?? messages[locale].unexpected;
}

/**
 * `errorMessage` without its stand-in: null for errors Catch has no words for, which includes the
 * codes that carry only the system's text (`failed`, `chat_json`, `chat_path`). A sentence that
 * would wrap the reason can then leave it out rather than nest the generic stand-in.
 */
export function knownErrorMessage(error: unknown, locale: Locale): string | null {
  if (typeof error === "string" && error) return error;
  if (typeof error === "object" && error !== null) {
    try {
      const rendered = commandMessage(error as CommandError, locale);
      if (typeof rendered === "string" && rendered) return rendered;
    } catch {
      // A rejection outside the bindings can have a malformed code or payload.
    }
  }
  return null;
}

/** Whether a sync stopped because the disk holding Catch's data is full, which only freeing space fixes. */
export function syncFailureDiskFull(reason: SyncFailure): boolean {
  return reason.code === "store" && storeFailureDiskFull(reason.reason);
}

/** The OS's or SQLite's own words behind a failed sync, for 「详情」. */
export function syncFailureDetail(reason: SyncFailure): string | null {
  return reason.code === "store" ? storeFailureDetail(reason.reason) : null;
}

function commandDetail(command: CommandError, locale: Locale): string | null | undefined {
  switch (command.kind) {
    case "failed":
      return command.message;
    case "update_check_failed":
    case "chat_json":
    case "chat_path":
    case "chat_git_exited":
    case "chat_git_io":
    case "file_io":
    case "skill_failed":
    case "terminal_command_failed":
      return command.detail;
    case "launcher_exited":
      return command.stderr || null;
    case "store":
      return storeFailureDetail(command.reason);
    case "sync_failed":
      return syncFailureDetail(command.reason);
    case "write_refused":
      return command.reason.code === "store_failed" ? syncFailureDetail(command.reason.reason) : null;
    case "shutdown":
      return command.reason === "unconfirmed" ? "BACKEND_EXIT_UNCONFIRMED" : null;
    case "chat_issue":
      return chatIssueDetail(command.reason, locale);
    case "chat_reference":
      return command.reason.code === "read_failed" ? command.reason.detail : null;
    case "chat_setup":
      return chatSetupErrorDetail(command.reason);
    case "source_directory":
      return command.reason.code === "unreadable" ? command.reason.detail : null;
    case "sources_unread":
      return readProblemDetail(command.unread.problem);
    default:
      return undefined;
  }
}

/**
 * The failing system's own words behind a rejection (an OS, SQLite or Git error, a thrown error's
 * message), as they came, for 「详情」; null when the reason says all there is.
 */
export function errorDetail(error: unknown, locale: Locale = "en"): string | null {
  if (typeof error !== "object" || error === null) return null;
  try {
    const detail = commandDetail(error as CommandError, locale);
    if (detail !== undefined) return detail || null;
  } catch {
    // A rejection outside the bindings can have a malformed code or payload.
  }
  return "message" in error && typeof error.message === "string" && error.message ? error.message : null;
}

/** Installing found that Catch could not confirm its background work exited. */
export function isExitUnconfirmed(error: unknown): boolean {
  const command = error as CommandError | null;
  return command?.kind === "shutdown" && command.reason === "unconfirmed";
}
