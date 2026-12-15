import { rm } from "node:fs/promises";

import type { Page } from "@playwright/test";
import { titles } from "../e2e-engine/content/conversation.ts";
import { codexFiles, movedWorktree } from "../e2e-engine/design/sample.ts";
import type { Shot } from "./screen-capture.ts";
import { openStreamingConversation as openConversation, openTitled } from "./screen-navigation.ts";
import { pickCatch } from "./screen-prepare.ts";

/** The design sample, read by the real engine; the content fixture's shots name their server. */
export const server = "design";

/** The content fixture's Codex conversation with a sub-agent, read by the real engine. */
const openNavigation = async (page: Page) => {
  await openTitled(titles.streaming)(page);
  await page.getByText("子会话 · 1", { exact: true }).waitFor();
};

export const shots: Shot[] = [
  {
    file: "extra-conversation-questions.png",
    server: "content",
    light: true,
    act: async (page) => {
      await openTitled(titles.long)(page);
      await page.getByRole("radio", { name: "只看我说的" }).click();
      await page.getByText("24 次提问").waitFor();
      await page.getByRole("article").filter({ hasText: "第 23 轮：" }).waitFor();
      await page.locator(".transcript").press("Home");
      await page.locator(".message-day").first().waitFor();
      await page.locator(".transcript").evaluate((el) => {
        (el as unknown as { scrollTop: number }).scrollTop = 0;
      });
      await page.getByRole("article").filter({ hasText: "第 4 轮：" }).hover();
    },
  },
  { file: "extra-conversation-navigation.png", server: "content", light: true, act: openNavigation },
  {
    file: "extra-conversation-find-source.png",
    server: "content",
    light: true,
    act: async (page) => {
      await openTitled(titles.markdown)(page);
      await page.getByRole("button", { name: "在对话中查找" }).click();
      await page.getByRole("searchbox", { name: "在对话中查找" }).fill("[^1]:");
      await page.locator(".transcript-source-match mark").waitFor();
    },
  },
  {
    file: "extra-conversation-navigation-find.png",
    server: "content",
    light: true,
    act: async (page) => {
      await openNavigation(page);
      await page.getByRole("button", { name: "在对话中查找" }).click();
      const field = page.getByRole("searchbox", { name: "在对话中查找" });
      await field.fill("readFileSync");
      await field.press("Enter");
      await page.getByText("2 / 2 处", { exact: true }).waitFor();
    },
  },
  {
    file: "extra-conversation-navigation-child.png",
    server: "content",
    light: true,
    act: async (page) => {
      await openNavigation(page);
      await page.getByText("子会话 · 1", { exact: true }).click();
      await page.getByRole("button", { name: "子会话 流式读取测试结果" }).click();
      await page.getByText("子会话输入", { exact: true }).waitFor();
    },
  },
  {
    file: "extra-conversation-navigation-children.png",
    server: "content",
    act: async (page) => {
      await openTitled(titles.delegated)(page);
      await page.getByText("子会话 · 28", { exact: true }).click();
      await page.getByRole("button", { name: "子会话 流式读取测试结果 1", exact: true }).waitFor();
    },
  },
  {
    file: "extra-conversation-long-directory.png",
    server: "content",
    act: async (page) => {
      await page.setViewportSize({ width: 1100, height: 720 });
      await openTitled(titles.directory)(page);
      await page.locator(".conversation-navigation").getByText("main", { exact: true }).waitFor();
    },
  },
  {
    file: "extra-recover-moved-worktree-cancelled.png",
    // Read once, the streaming conversation's worktree is gone.
    prepare: (engine) => engine.setFaults(movedWorktree),
    setup: pickCatch,
    act: async (page) => {
      await openConversation(page);
      await page.getByRole("button", { name: "接着做", exact: true }).click();
      await page.getByRole("button", { name: "选择工作目录" }).click();
      await page.getByRole("button", { name: "脱敏并预览" }).click();
      await page.getByRole("heading", { name: "确认最终发送内容" }).waitFor();
      await page.getByRole("button", { name: "取消", exact: true }).click();
      await page.getByRole("button", { name: "选择工作目录" }).waitFor();
    },
  },
  {
    file: "extra-project-timeline-after-close.png",
    act: async (page) => {
      await page
        .getByRole("navigation", { name: "页面" })
        .getByRole("button", { name: "catch-playground", exact: true })
        .click();
      await page.getByRole("button", { name: /^把 Codex 适配器改成流式读取/ }).click();
      await page.getByRole("button", { name: "关闭，回到时间轴" }).click();
      await page.locator(".tree-head .tree-timeline").waitFor();
    },
  },
  {
    file: "extra-project-timeline-narrow.png",
    act: async (page) => {
      await page.setViewportSize({ width: 720, height: 600 });
      await page
        .getByRole("navigation", { name: "页面" })
        .getByRole("button", { name: "catch-playground", exact: true })
        .click();
      await page.locator(".tree-head .tree-timeline").waitFor();
    },
  },
  { file: "all-projects-conversation.png", light: true, act: openConversation },
  {
    file: "extra-conversation-occupied.png",
    light: true,
    // Another Codex app holds the conversation, so the scripted agent cannot open it.
    prepare: (engine) => engine.controlAgent({ open: "occupied" }),
    act: async (page) => {
      await openConversation(page);
      await page.getByRole("button", { name: "接着做", exact: true }).click();
      await page.getByRole("heading", { name: "这条对话已在别处打开" }).waitFor();
    },
  },
  {
    file: "extra-conversation-continue-menu.png",
    act: async (page) => {
      await openConversation(page);
      await page.getByRole("button", { name: "换个 Agent 接着做或复制上下文" }).click();
      await page.getByRole("menuitem", { name: "复制上下文" }).waitFor();
    },
  },
  {
    file: "extra-conversation-history-only.png",
    // Read once, the agent's file is deleted: only the history Catch archived is left.
    prepare: async (engine) => rm(`${await engine.homeDir()}/${codexFiles.streaming}`),
    act: async (page) => {
      await openConversation(page);
      await page.getByRole("button", { name: "接着做", exact: true }).click();
      await page.getByRole("button", { name: "用这段上下文新开对话" }).waitFor();
    },
  },
];
