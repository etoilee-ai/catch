import type { Page } from "@playwright/test";

import { openConversation, titles } from "../e2e-engine/content/conversation.ts";

export { openStreamingConversation } from "../e2e-engine/design/sample.ts";

export const openPage = (name: string) => (page: Page) =>
  page.getByRole("navigation", { name: "页面" }).getByRole("button", { name }).click();

// The rail's first project row is every project.
export const showAllProjects = (page: Page) =>
  page.getByRole("button", { name: "全部项目", exact: true }).click();
export const openSettings = (page: Page) => page.getByRole("button", { name: /^(设置|Settings)$/ }).click();
export const openLibrarySettings = async (page: Page) => {
  await openSettings(page);
  await page.getByRole("button", { name: "会话复用", exact: true }).click();
};
export const openSourceSettings = async (page: Page) => {
  await openSettings(page);
  await page.getByRole("button", { name: "来源与项目", exact: true }).click();
};
export const openSearch = (page: Page) => page.getByRole("button", { name: "搜索", exact: true }).click();

export const homeTitle = (page: Page) => page.getByRole("heading", { level: 1, name: /^今天/ }).waitFor();

/** Opens a conversation of the content fixture by the title its records give it. */
export const openTitled = (title: string) => (page: Page) => openConversation(page, title);
/** The content fixture's adapter task, with references, inline JSON and highlighted code. */
export const openReferences = openTitled(titles.references);
