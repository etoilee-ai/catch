// The conversations of fixtures/engine-preview/content, by the titles their records give them.
import type { Page } from "@playwright/test";

export { continueHere, send } from "../support/chat.ts";

export const titles = {
  references: "流式读取的代码位置",
  oversized: "很长的代码块",
  gone: "已删除文件的引用",
  deep: "很深的目录里的同名文件",
  large: "很长的方案文件",
  outside: "超出预览范围的引用",
  empty: "空文件的引用",
  mixed: "换行混用的文件",
  pictures: "对照两张设计截图",
  pasted: "贴了截图的回复",
  reports: "导出流式读取方案的文档",
  scratchpad: "临时截图",
  working: "长对话：把 Codex 适配器改成流式读取",
  long: "长对话里的方案",
  /** Codex's, on a Git branch, with an interim reply and one sub-agent. */
  streaming: "把 Codex 会话文件的读取改成逐行流式",
  /** Codex's, with 28 sub-agents. */
  delegated: "把旧格式的 28 个样本分给子 agent",
  markdown: "整理 PR 和测试结果",
  directory: "很长的工作目录",
  /** Claude Code's, continued from the archived Codex conversation of another project. */
  relay: "接着配签名证书",
} as const;

/** Agent files of those conversations, relative to the server's home. */
export const files = {
  pasted: ".claude/projects/-Users-me-work-gallery/c61b3735-d9c8-5b7c-a93e-8faf2a0f8dd4.jsonl",
  references: ".claude/projects/-Users-me-work-adapter/d372a436-032d-5204-98cf-db253672b4ca.jsonl",
  relay: ".claude/projects/-Users-me-work-navigation/c3146d72-55b0-5986-abd8-718117273b7b.jsonl",
} as const;

/**
 * Rows each repeated turn pair of the long working conversation projects to, by reading view: two
 * prompts, a command, a reply, an edit and the file it wrote, a failed test run, an interim and a
 * final reply. Compact folds the command and the edit into work and the interim reply into its
 * progress.
 */
export const workingRows = { full: 9, compact: 8, mine: 2, repeats: 20 } as const;

export const inlineJson = '{"exit_code":42,"signal":null}';

/** Opens a conversation from every project's list. */
export async function openConversation(page: Page, title: string) {
  if (page.url() === "about:blank") await page.goto("/");
  await page.getByRole("button", { name: "全部项目", exact: true }).click();
  await page.getByRole("button", { name: new RegExp(`^${title}`) }).click();
}
