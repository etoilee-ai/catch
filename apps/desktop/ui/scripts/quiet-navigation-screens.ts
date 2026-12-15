import type { Page } from "@playwright/test";

import { titles } from "../e2e-engine/content/conversation.ts";
import type { Shot } from "./screen-capture.ts";
import { openTitled } from "./screen-navigation.ts";

export const server = "content";

async function openNavigation(page: Page) {
  await openTitled(titles.streaming)(page);
  await page.locator("[data-child-trigger]").first().waitFor();
}

export const shots: Shot[] = [
  {
    file: "extra-conversation-quiet-navigation-wide.png",
    light: true,
    act: openNavigation,
  },
  {
    file: "extra-conversation-quiet-navigation-narrow.png",
    light: true,
    act: async (page) => {
      await page.setViewportSize({ width: 960, height: 800 });
      await openNavigation(page);
    },
  },
  {
    file: "extra-conversation-quiet-navigation-menu.png",
    light: true,
    act: async (page) => {
      await page.setViewportSize({ width: 960, height: 800 });
      await openNavigation(page);
      await page.getByText("子会话 · 1", { exact: true }).click();
      await page.getByRole("button", { name: "子会话 流式读取测试结果" }).waitFor();
    },
  },
];
