import type { Page } from "@playwright/test";
import { continueHere, send } from "../e2e-engine/support/chat.ts";
import type { Shot } from "./screen-capture.ts";
import { openStreamingConversation } from "./screen-navigation.ts";

/** The design sample, read by the real engine. */
export const server = "design";

/**
 * The scripted agent's failed build in the streaming conversation, streamed as Codex's adapter
 * recorded it (crates/chat/src/tests/data/codex-terminal-2.8.0.json), its full output expanded.
 */
const openTerminalOutput = async (page: Page) => {
  await openStreamingConversation(page);
  await continueHere(page);
  await send(page, "run the build");
  const failed = page.locator("details.message-tool[data-failed]").last();
  await failed.getByRole("status").filter({ hasText: "退出码 7" }).waitFor();
  await failed.getByRole("button", { name: "展开完整输出" }).click();
  await failed.locator(".message-text > pre").waitFor();
  return failed;
};
export const shots: Shot[] = [
  {
    file: "extra-conversation-terminal-output.png",
    light: true,
    act: async (page) => {
      await openTerminalOutput(page);
    },
  },
  {
    file: "extra-conversation-terminal-diagnostics.png",
    light: true,
    act: async (page) => {
      const failed = await openTerminalOutput(page);
      await failed.getByText("原始诊断", { exact: true }).click();
      await failed.locator(".tool-diagnostics[open] pre").waitFor();
      await failed.getByRole("button", { name: "复制原始诊断（脱敏）" }).scrollIntoViewIfNeeded();
    },
  },
];
