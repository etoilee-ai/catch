import type { Page } from "@playwright/test";
import type { Shot } from "./screen-capture.ts";
import { openStreamingConversation as open } from "./screen-navigation.ts";
import { openConversation, titles, workingRows } from "../e2e-engine/content/conversation.ts";

/** The design sample's recorded streaming conversation; the content fixture's shots name it. */
export const server = "design";

/** The work of the streaming conversation's second turn: an edit and the failed test run. */
const openTools = async (page: Page) => {
  await open(page);
  const tools = page.locator("details.tool-run > summary").filter({ hasText: "工具调用 3 次" });
  await tools.waitFor();
  return tools;
};

export const shots: Shot[] = [
  {
    file: "extra-conversation-reading-history.png",
    light: true,
    // The history read never finishes.
    prepare: (engine) => engine.control({ method: "chatHistory", hold: true }),
    act: async (page) => {
      await open(page);
      await page.getByRole("status", { name: "正在读取对话" }).waitFor();
    },
  },
  {
    file: "extra-conversation-markdown.png",
    light: true,
    server: "content",
    act: async (page) => {
      await openConversation(page, titles.markdown);
      await page.getByRole("link", { name: "PR #72 · 让会话浏览保持稳定" }).waitFor();
    },
  },
  {
    file: "extra-conversation-markdown-wide.png",
    server: "content",
    act: async (page) => {
      await page.setViewportSize({ width: 1100, height: 720 });
      await openConversation(page, titles.markdown);
      await page.getByRole("cell", { name: "Rightmost cell" }).scrollIntoViewIfNeeded();
    },
  },
  {
    file: "extra-conversation-compact.png",
    light: true,
    act: async (page) => {
      await openTools(page);
    },
  },
  {
    file: "extra-conversation-compact-expanded.png",
    light: true,
    act: async (page) => {
      await (await openTools(page)).click();
      await page.locator("details.tool-run[open] details.message-tool > summary").first().waitFor();
    },
  },
  {
    file: "extra-conversation-message-copy.png",
    light: true,
    act: async (page) => {
      await openTools(page);
      // The turn's final reply.
      const reply = page.locator(".message").filter({ hasText: "先处理 response_item 事件" });
      await reply.hover();
      await reply.getByRole("button", { name: "复制（脱敏）" }).hover();
      await reply.getByRole("tooltip", { name: "复制（脱敏）" }).waitFor();
    },
  },
  {
    file: "extra-conversation-jump-to-latest.png",
    light: true,
    server: "content",
    act: async (page) => {
      await openConversation(page, titles.working);
      const transcript = page.locator(".transcript");
      await page.getByRole("radio", { name: "完整", exact: true }).click();
      await transcript.locator(`[data-index='${workingRows.full * workingRows.repeats - 1}']`).waitFor();
      await transcript.hover({ position: { x: 60, y: 120 } });
      await page.mouse.wheel(0, -500);
      await page.getByRole("button", { name: "回到最新" }).waitFor();
      await page.mouse.move(0, 0);
      await page.getByRole("button", { name: "在对话中查找" }).focus();
      await page.keyboard.press("Tab");
    },
  },
  {
    file: "extra-conversation-focus-wide.png",
    act: async (page) => {
      await open(page);
      await page.getByRole("button", { name: "专注对话", exact: true }).click();
      const restore = page.getByRole("button", { name: "还原分栏", exact: true });
      await restore.waitFor();
      await page.mouse.move(0, 0);
      await restore.blur();
    },
  },
  {
    file: "extra-conversation-focus.png",
    act: async (page) => {
      await page.setViewportSize({ width: 900, height: 650 });
      await open(page);
      await page.getByRole("button", { name: "会话列表", exact: true }).waitFor();
      await page.getByRole("button", { name: "接着做", exact: true }).click();
      await page.getByRole("textbox", { name: "给 Agent 的消息" }).waitFor();
    },
  },
];
