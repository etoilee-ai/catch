import type { SourceDirectoryIssue } from "@catch/bindings";

import { defineMessages, languageTags, type Locale } from "../lib/i18n";

const messages = defineMessages(
  {
    notAbsolute: "请选择完整的 Agent 目录路径。",
    unsupported: "此 Agent 没有可选择的会话目录。",
    missing: (agent: string, folders: string) =>
      folders === "" ? `找不到 ${agent} 的会话目录。` : `请选择包含 ${folders} 的 ${agent} 配置目录。`,
    unreadable: (path: string) => `无法读取 ${path}。请检查这个目录能否访问后再试。`,
  },
  {
    notAbsolute: "Choose an absolute path to the agent directory.",
    unsupported: "This agent does not support a session directory you can choose.",
    missing: (agent, folders) =>
      folders === ""
        ? `No ${agent} session directory was found.`
        : `Choose the ${agent} configuration directory containing ${folders}.`,
    unreadable: (path) => `Could not read ${path}. Check that the folder can be opened, then try again.`,
  },
);

export function sourceDirectoryIssueText(issue: SourceDirectoryIssue, locale: Locale): string {
  const t = messages[locale];
  switch (issue.code) {
    case "not_absolute":
      return t.notAbsolute;
    case "unsupported_agent":
      return t.unsupported;
    case "missing_sessions": {
      const folders = new Intl.ListFormat(languageTags[locale], { type: "disjunction" }).format(
        issue.folders,
      );
      return t.missing(issue.agent, folders);
    }
    case "unreadable":
      return t.unreadable(issue.path);
  }
  return issue satisfies never;
}
