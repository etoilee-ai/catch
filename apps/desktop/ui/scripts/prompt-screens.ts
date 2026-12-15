import { expect, type Page } from "@playwright/test";

import type { Shot } from "./screen-capture.ts";
import { openPage } from "./screen-navigation.ts";

const openPrompts = openPage("我的提示词");
const openAllPrompts = async (page: Page) => {
  await openPrompts(page);
  await page.getByRole("tab", { name: /^全部/ }).click();
};
const openFrequentPrompts = async (page: Page) => {
  await openPrompts(page);
  await page.getByRole("tab", { name: /^常用/ }).click();
};
// The newest prompt the user sent in the streaming conversation.
const source = (page: Page) =>
  page.getByRole("button", { name: /^打开来源对话 · catch-playground · Codex · / }).first();
const locatePrompt = async (page: Page) => {
  await openAllPrompts(page);
  await source(page).click();
  await page.locator("[data-prompt-target]").waitFor();
};

/** The design sample, read by the real engine. */
export const server = "design";

export const shots: Shot[] = [
  { file: "prompts.png", light: true, act: openAllPrompts },
  {
    file: "extra-prompts-source.png",
    act: async (page) => {
      await openAllPrompts(page);
      await source(page).hover();
    },
  },
  { file: "extra-prompts-in-conversation.png", light: true, act: locatePrompt },
  {
    file: "extra-prompts-after-switching-conversations.png",
    act: async (page) => {
      await locatePrompt(page);
      await page.getByRole("button", { name: /^资料列表按天分组/ }).click();
      await expect(page.getByRole("button", { name: "返回我的提示词", exact: true })).toBeVisible();
    },
  },
  { file: "prompts-frequent.png", light: true, act: openFrequentPrompts },
  {
    file: "extra-prompts-no-frequent.png",
    act: async (page) => {
      await openFrequentPrompts(page);
      const remove = page.getByRole("button", { name: "移出常用" });
      for (let remaining = await remove.count(); remaining > 0; remaining--) {
        await remove.first().click();
        await expect(remove).toHaveCount(remaining - 1);
      }
      await expect(page.getByRole("tab", { name: /^全部/, selected: true })).toBeVisible();
    },
  },
  {
    file: "extra-prompts-copied.png",
    light: true,
    act: async (page) => {
      await openFrequentPrompts(page);
      await page.getByRole("button", { name: "复制提示词" }).first().click();
      await page.locator(".prompt-copy-toast").getByText("已复制", { exact: true }).waitFor();
    },
  },
  {
    file: "extra-prompts-copy-original.png",
    light: true,
    act: async (page) => {
      await openFrequentPrompts(page);
      await page.getByRole("button", { name: "复制提示词" }).first().click({ button: "right" });
      await page.getByRole("menuitem", { name: "复制原文" }).waitFor();
    },
  },
  {
    file: "extra-prompts-markdown.png",
    act: async (page) => {
      await openAllPrompts(page);
      await page.getByRole("searchbox", { name: "搜索提示词" }).fill("给 Codex 适配器加几份");
      await page.getByRole("button", { name: /^展开/ }).click();
    },
  },
  {
    file: "extra-prompts-expanded.png",
    act: async (page) => {
      await openFrequentPrompts(page);
      await page
        .getByRole("listitem")
        .filter({ hasText: "按 Catch 的设计规范出一版设计稿" })
        .getByRole("button", { name: /^展开/ })
        .click();
    },
  },
  {
    file: "extra-prompts-none.png",
    act: async (page) => {
      await openAllPrompts(page);
      await page.getByRole("searchbox", { name: "搜索提示词" }).fill("签名证书");
    },
  },
];

shots.push({
  file: "extra-prompts-match.png",
  light: true,
  act: async (page) => {
    await openFrequentPrompts(page);
    await page.getByRole("searchbox").fill("设计思路");
    await page.locator(".prompt mark").waitFor();
  },
});
