import type { EngineIssue, QuarantineReason } from "@catch/bindings";

import { defineMessages, type Locale } from "../lib/i18n";
import { sourceDirectoryIssueText } from "./source-directory-errors";

const messages = defineMessages(
  {
    unknownSession: (agent: string, session: string) => `找不到 ${agent} 的会话 ${session}。`,
    notAProject: "未归类的会话不属于任何项目。",
    mergeIntoItself: "不能将项目合并到自身。",
    reader_panic: "读取来源文件时意外中断。",
    parser_panic: "解析来源文件时意外中断。",
    invalid_data: "来源文件包含无效的数据。",
    unexpected_eof: "来源文件意外结束。",
    crashed: "Catch 两次在读取来源文件时意外退出。",
  },
  {
    unknownSession: (agent, session) => `Catch couldn’t find conversation ${session} for ${agent}.`,
    notAProject: "Unclassified conversations don’t belong to a project.",
    mergeIntoItself: "A project can’t be merged into itself.",
    reader_panic: "The source reader stopped unexpectedly.",
    parser_panic: "The source parser stopped unexpectedly.",
    invalid_data: "The source file contains invalid data.",
    unexpected_eof: "The source file ended unexpectedly.",
    crashed: "Catch quit unexpectedly twice while reading the source file.",
  },
);

const isolated = defineMessages(
  {
    reader_panic: "读取时中断",
    parser_panic: "解析时出错",
    invalid_data: "数据无效",
    unexpected_eof: "文件不完整",
    crashed: "读取时 Catch 两次意外退出",
  },
  {
    reader_panic: "reading stopped",
    parser_panic: "parsing failed",
    invalid_data: "invalid data",
    unexpected_eof: "incomplete file",
    crashed: "Catch quit twice while reading it",
  },
);

/** Why Catch isolated a source file, as a short phrase for a sentence or label that names it. */
export function isolatedText(reason: QuarantineReason, locale: Locale): string {
  return (isolated[locale] satisfies Record<QuarantineReason, string>)[reason];
}

export function engineIssueText(reason: EngineIssue, locale: Locale): string {
  const t = messages[locale];
  switch (reason.code) {
    case "unknown_session":
      return t.unknownSession(reason.agent, reason.session_id);
    case "not_a_project":
      return t.notAProject;
    case "merge_into_itself":
      return t.mergeIntoItself;
    case "source_directory":
      return sourceDirectoryIssueText(reason.reason, locale);
    case "source_fault":
      return (t satisfies Record<QuarantineReason, string>)[reason.reason];
  }
  return reason satisfies never;
}
