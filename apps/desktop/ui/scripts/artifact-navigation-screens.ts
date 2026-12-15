import { expect, type Page } from "@playwright/test";

import type { Shot } from "./screen-capture.ts";
import { openPage } from "./screen-navigation.ts";

export const server = "design";

const openLinked = async (page: Page) => {
  await openPage("资料")(page);
  await page.getByRole("searchbox", { name: "搜索资料" }).fill(".md");
  await page.getByRole("button", { name: "Codex 适配器流式读取方案", exact: true }).click();
  await page.getByRole("region", { name: "资料预览" }).getByRole("button", { name: "打开关联会话" }).click();
  await expect(page.getByRole("region", { name: "对话", exact: true })).toBeVisible();
};

export const shots: Shot[] = [
  { file: "extra-artifacts-linked-conversation.png", light: true, act: openLinked },
  {
    file: "extra-artifacts-returned-preview.png",
    light: true,
    act: async (page) => {
      await openLinked(page);
      await page.getByRole("button", { name: "返回资料", exact: true }).click();
      await expect(page.getByRole("searchbox", { name: "搜索资料" })).toHaveValue(".md");
      await expect(
        page.getByRole("region", { name: "资料预览" }).getByRole("heading", { name: "问题", exact: true }),
      ).toBeVisible();
    },
  },
  {
    file: "extra-artifacts-linked-conversation-narrow.png",
    act: async (page) => {
      await page.setViewportSize({ width: 760, height: 560 });
      await openLinked(page);
      await expect(page.getByRole("button", { name: "返回资料", exact: true })).toBeInViewport();
    },
  },
];
