import type { Page } from "@playwright/test";
import { openStreamingConversation } from "./screen-navigation.ts";
import type { Shot } from "./screen-capture.ts";

async function openGroups(page: Page) {
  await openStreamingConversation(page);
  await page.getByRole("button", { name: "阅读会话库" }).click();
  await page.locator(".library-author").first().waitFor();
  await page.locator(".library-message").last().scrollIntoViewIfNeeded();
}

export const server = "design";
export const shots: Shot[] = [
  {
    file: "extra-library-turn-jump.png",
    light: true,
    start: "markdown-library",
    act: async (page) => {
      await openGroups(page);
      await page.getByRole("button", { name: "专注阅读", exact: true }).click();
      await page.getByRole("button", { name: /跳转到提问/ }).click();
      await page.getByRole("menu", { name: "跳转到提问" }).waitFor();
    },
  },
  {
    file: "extra-library-focus.png",
    light: true,
    start: "markdown-library",
    act: async (page) => {
      await openGroups(page);
      await page.getByRole("button", { name: "专注阅读", exact: true }).click();
      await page.getByRole("button", { name: "退出专注" }).waitFor();
    },
  },
  {
    file: "extra-library-results.png",
    light: true,
    start: "markdown-library",
    act: async (page) => {
      await openGroups(page);
      await page.getByRole("button", { name: "在正文中查找", exact: true }).click();
      const box = page.getByRole("searchbox", { name: "在正文中查找" });
      await box.fill("方案");
      await page.locator("[data-reading-match]").waitFor();
      await box.press("Enter");
      await page.getByRole("navigation", { name: "正文匹配项" }).waitFor();
    },
  },
  {
    file: "extra-library-find-narrow.png",
    light: true,
    start: "markdown-library",
    act: async (page) => {
      await openGroups(page);
      await page.setViewportSize({ width: 400, height: 620 });
      await page.getByRole("button", { name: "在正文中查找", exact: true }).click();
      await page.getByRole("searchbox", { name: "在正文中查找" }).fill("41 个测试");
      await page.locator("[data-reading-match]").waitFor();
    },
  },
  {
    file: "extra-library-message-groups.png",
    light: true,
    start: "markdown-library",
    act: openGroups,
  },
  {
    file: "extra-library-turn-outline.png",
    light: true,
    start: "markdown-library",
    act: async (page) => {
      await openGroups(page);
      await page.getByRole("button", { name: "切换会话目录" }).click();
      await page.getByRole("navigation", { name: "会话目录" }).waitFor();
    },
  },
  {
    file: "extra-library-progress-open.png",
    light: true,
    start: "markdown-library",
    act: async (page) => {
      await openGroups(page);
      await page.locator(".library-work > summary").click();
      await page.locator(".library-progress").waitFor();
    },
  },
  ...[1280, 390, 389].map((width): Shot => ({
    file: width === 1280 ? "extra-library-reading-options.png" : `extra-library-reading-options-${width}.png`,
    light: true,
    start: "markdown-library",
    act: async (page) => {
      await openGroups(page);
      await page.setViewportSize({ width, height: 800 });
      await page.getByRole("button", { name: "文件操作", exact: true }).click();
      await page.getByRole("menu").waitFor();
    },
  })),
  {
    file: "extra-library-progress-find.png",
    light: true,
    start: "markdown-library",
    act: async (page) => {
      await openGroups(page);
      await page.getByRole("button", { name: "在正文中查找", exact: true }).click();
      await page.getByRole("searchbox", { name: "在正文中查找" }).fill("41 个测试");
      await page.locator("[data-reading-match]").waitFor();
    },
  },
  {
    file: "extra-library-message-groups-narrow.png",
    light: true,
    start: "markdown-library",
    act: async (page) => {
      await openGroups(page);
      await page.setViewportSize({ width: 600, height: 800 });
      await page.locator(".library-message").last().scrollIntoViewIfNeeded();
    },
  },
];
