import type { Shot } from "./screen-capture.ts";
import { openSourceSettings, openStreamingConversation } from "./screen-navigation.ts";

/** The design sample, read by the real engine. */
export const server = "design";

export const shots: Shot[] = [
  {
    file: "extra-buttons-split-menu.png",
    light: true,
    act: async (page) => {
      await openStreamingConversation(page);
      await page.getByRole("button", { name: "换个 Agent 接着做或复制上下文", exact: true }).focus();
      await page.keyboard.press("ArrowDown");
      await page.getByRole("menuitem", { name: "换个 Agent 接着做", exact: true }).waitFor();
    },
  },
  {
    file: "extra-buttons-invocation-copied.png",
    light: true,
    act: async (page) => {
      await openStreamingConversation(page);
      await page.getByRole("radio", { name: "完整", exact: true }).click();
      const tool = page
        .locator("details.message-tool")
        .filter({ has: page.locator(".tool-invocation") })
        .first();
      await tool.locator(":scope > summary").click();
      const invocation = tool.locator(".tool-invocation").first();
      await invocation.locator(":scope > summary").click();
      await invocation.getByRole("button", { name: "复制调用（脱敏）", exact: true }).click();
      await invocation.getByRole("button", { name: "已复制（脱敏）", exact: true }).waitFor();
    },
  },
  {
    file: "extra-buttons-source-saving.png",
    light: true,
    // Saving the chosen folder never finishes.
    prepare: (engine) => engine.control({ method: "setSourceDirectory", hold: true }),
    act: async (page) => {
      await openSourceSettings(page);
      await page.getByRole("button", { name: "更换 Claude Code 的配置目录", exact: true }).click();
      await page.getByRole("button", { name: "正在保存 Claude Code 会话位置", exact: true }).waitFor();
    },
  },
  {
    file: "extra-buttons-conversation-find.png",
    light: true,
    act: async (page) => {
      await openStreamingConversation(page);
      await page.getByRole("button", { name: "在对话中查找", exact: true }).click();
      const input = page.getByRole("searchbox", { name: "在对话中查找", exact: true });
      await input.fill("测试");
      await page.getByRole("separator").focus();
      for (let i = 0; i < 14; i++) await page.keyboard.press("ArrowRight");
      await input.focus();
    },
  },
];
