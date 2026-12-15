import type { Page } from "@playwright/test";

import { titles } from "../e2e-engine/content/conversation.ts";
import type { Shot } from "./screen-capture.ts";

export const server = "content";

async function openChild(page: Page, narrow = false, english = false) {
  if (narrow) await page.setViewportSize({ width: 960, height: 800 });
  await page.getByRole("button", { name: english ? "All projects" : "全部项目", exact: true }).click();
  await page.getByRole("button", { name: new RegExp(`^${titles.streaming}`) }).click();
  await page.locator("[data-child-trigger]").click();
  await page.getByRole("button", { name: /流式读取测试结果/ }).click();
  await page.getByText(english ? "Subconversation input" : "子会话输入", { exact: true }).waitFor();
  // Show the resting appearance; entering a child intentionally focuses its return control.
  await page.locator("[data-child-back]").blur();
  await page.mouse.move(0, 0);
}

export const shots: Shot[] = [
  {
    file: "extra-conversation-child-navigation-wide.png",
    light: true,
    act: (page) => openChild(page),
  },
  {
    file: "extra-conversation-child-navigation-narrow.png",
    light: true,
    act: (page) => openChild(page, true),
  },
  {
    file: "extra-conversation-child-navigation-english.png",
    light: true,
    locale: "en-US",
    act: (page) => openChild(page, true, true),
  },
  {
    file: "extra-conversation-child-navigation-name.png",
    light: true,
    locale: "en-US",
    act: async (page) => {
      await openChild(page, true, true);
      await page.setViewportSize({ width: 560, height: 800 });
      await page.locator('[aria-current="location"]').focus();
      await page.getByRole("tooltip").waitFor();
    },
  },
];
