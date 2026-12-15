// A stepped Codex turn in the design's streaming conversation: consecutive commands the reader sees
// folded into one work log, split into batches by the progress said between them, then more
// progress, a second log and the end of the turn. Each update has the shape Codex's ACP adapter
// streams a command in (crates/chat/src/tests/data/codex-terminal-2.8.0.json); catch-chat folds them.
import type { Page } from "@playwright/test";

import { continueHere, send } from "../support/chat.ts";
import { openStreamingConversation } from "./sample.ts";

/** One step a test hands the scripted agent (`stepAgent`). */
export type WorkStep = { updates: object[]; end?: "end_turn" };

/** The streaming conversation's folder under the server's home. */
export const workFolder = (home: string) => `${home}/Downloads/示例/client/catch-playground`;

/** The first command's output, which the reader opens in full. */
export const firstOutput =
  "codex.mjs:1:import { readFileSync } from 'node:fs';\ncodex.mjs:14:  const text = readFileSync(file, 'utf8');\n";
/** The first command, whose row the reader opens. */
export const firstCommand = `rg -n "readFileSync" codex.mjs test`;
/** The progress said after the batches, which streams on, and the words each later step adds. */
export const progress = {
  visible: "readline 版本已接上，正在跑大文件用例……",
  more: "内存峰值 38MB。",
  fold: "大文件用例通过，再看一遍旧格式。",
  second: "旧格式用例也通过了，最后整体跑一遍。",
  final: "改好了：codex.mjs 用 readline 逐行读取，旧格式继续一次性解析，43 个测试全部通过。",
} as const;

function command(cwd: string, id: string, run: string, output: string, read?: string) {
  const terminal = { terminal_id: id };
  return [
    {
      sessionUpdate: "tool_call",
      toolCallId: id,
      name: "exec_command",
      kind: read ? "read" : "execute",
      title: read ? `Read ${read.split("/").at(-1)}` : run,
      status: "in_progress",
      content: [{ type: "terminal", terminalId: id }],
      ...(read && { locations: [{ path: `${cwd}/${read}` }] }),
      rawInput: { command: run, cwd },
      _meta: { terminal_info: { cwd, ...terminal } },
    },
    {
      sessionUpdate: "tool_call_update",
      toolCallId: id,
      _meta: { terminal_output_delta: { data: output, ...terminal } },
    },
    {
      sessionUpdate: "tool_call_update",
      toolCallId: id,
      name: "exec_command",
      status: "completed",
      _meta: { terminal_exit: { exit_code: 0, signal: null, ...terminal } },
    },
  ];
}

const say = (text: string) => ({ sessionUpdate: "agent_message_chunk", content: { type: "text", text } });

/**
 * The turn's steps after the prompt: `initial` leaves three batches of commands with the progress
 * between them and the latest progress below; then that progress streams on (1), a command and new
 * progress fold it into the log as a fourth batch (2), a command after the new progress starts a
 * second log (3), more progress folds the one before it (4), and a last command and the final reply
 * end the turn (5).
 */
export function workSteps(home: string): [WorkStep, ...WorkStep[]] {
  const cwd = workFolder(home);
  const run = (index: number, line: string, output = "ok\n", read?: string) =>
    command(cwd, `call_work_${index}`, line, output, read);
  const test = (file: string) => `node --test ${file}`;
  return [
    {
      updates: [
        ...run(0, firstCommand, firstOutput),
        ...run(1, "wc -c test/fixtures/large-session.jsonl", "52428812 test/fixtures/large-session.jsonl\n"),
        ...run(2, test("test/codex.test.mjs"), "# tests 31\n# pass 31\n"),
        ...run(3, test("test/codex-legacy.test.mjs"), "# tests 12\n# pass 12\n"),
        ...run(4, "git status --short", " M codex.mjs\n"),
        say("现在 codex.mjs 在 parseSession 里一次读完整个文件，两个测试文件都直接传字符串。"),
        ...[5, 6, 7, 8, 9, 10].flatMap((index) => run(index, `git diff --stat HEAD~${index - 4}`)),
        say(
          "按 [docs/adapter-streaming.md](docs/adapter-streaming.md#L3) 的问题一节，先把 readFileSync 换成 readline，旧格式那段不动。",
        ),
        ...run(11, "node --version", "v22.11.0\n"),
        ...run(12, test("test/codex.test.mjs"), "# tests 31\n# pass 31\n"),
        ...run(13, "git diff --stat", " codex.mjs | 18 ++++++++++++------\n"),
        ...run(
          14,
          "sed -n '1,200p' test/codex.test.mjs",
          "import { test } from 'node:test';\n",
          "test/codex.test.mjs",
        ),
        ...run(15, "sed -n '1,200p' codex.mjs", "import { createReadStream } from 'node:fs';\n", "codex.mjs"),
        say(progress.visible),
      ],
    },
    { updates: [say(progress.more)] },
    {
      updates: [
        ...run(16, test("--test-name-pattern large test/codex.test.mjs"), "# pass 1\n"),
        say(progress.fold),
      ],
    },
    { updates: run(17, test("test/codex-legacy.test.mjs"), "# tests 12\n# pass 12\n") },
    { updates: [say(progress.second)] },
    { updates: [...run(18, "npm test", "# tests 43\n# pass 43\n"), say(progress.final)], end: "end_turn" },
  ];
}

/** Opens the streaming conversation, continues it on the scripted agent and starts a stepped turn. */
export async function startWork(page: Page) {
  await openStreamingConversation(page);
  await continueHere(page);
  await send(page, "step");
}

/** The log of the turn's first commands, by the first command it holds once open. */
export const firstRun = (page: Page) => page.locator("details.tool-run").filter({ hasText: firstCommand });

/** Opens the turn's first work log by keyboard, once its commands and progress arrived. */
export async function openWorkBatches(page: Page) {
  await page.getByText(progress.visible).waitFor();
  // The log is the last one: the latest progress follows it.
  await page.locator("details.tool-run > summary").last().focus();
  await page.keyboard.press("Enter");
  await firstRun(page).and(page.locator("[open]")).waitFor();
}

/** Opens the first command of the log with its invocation and full output, focusing its copy. */
export async function openWorkOutput(page: Page) {
  await openWorkBatches(page);
  const tool = firstRun(page).locator(".tool-run-entries > details.message-tool").first();
  await tool.locator(":scope > summary").click();
  await tool.getByText("原始调用", { exact: true }).click();
  const expand = tool.getByRole("button", { name: "展开完整输出", exact: true });
  await expand.click();
  // The full output is in once the read answered and its button went away.
  await expand.waitFor({ state: "detached" });
  await tool.locator(".message-text > pre").waitFor();
  await tool.getByRole("button", { name: "复制（脱敏）", exact: true }).focus();
}
