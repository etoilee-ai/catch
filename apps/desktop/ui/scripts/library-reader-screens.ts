import type { Shot } from "./screen-capture.ts";
import type { Page } from "@playwright/test";
import { failBusy, hold } from "./screen-prepare.ts";
import { openLibrarySettings, openStreamingConversation } from "./screen-navigation.ts";

async function openConversationLibrary(page: Page) {
  await openStreamingConversation(page);
  await page.getByRole("button", { name: "阅读会话库" }).click();
}

async function openLibrary(page: Page, english = false) {
  await page
    .getByRole("navigation", { name: english ? "Pages" : "页面" })
    .getByRole("button", { name: "research", exact: true })
    .click();
  await page.getByRole("button", { name: english ? "Read conversation library" : "阅读会话库" }).click();
  await page.locator(".library-leaf").first().click();
}

export const server = "design";
export const shots: Shot[] = [
  {
    file: "extra-conversation-library-reader.png",
    light: true,
    start: "markdown-library",
    act: async (page) => {
      await openConversationLibrary(page);
      await page.locator(".library-leaf[aria-current]").waitFor();
      await page.locator(".library-prose h1").first().waitFor();
    },
  },
  {
    file: "extra-conversation-library-opening.png",
    start: "markdown-library",
    prepare: hold("libraryConversation"),
    act: async (page) => {
      await openConversationLibrary(page);
      await page.getByRole("button", { name: "阅读会话库" }).locator(".spinner").waitFor();
    },
  },
  {
    file: "extra-conversation-library-open-failed.png",
    start: "markdown-library",
    prepare: failBusy("libraryConversation"),
    act: async (page) => {
      await openConversationLibrary(page);
      await page.getByText(/没能读取当前会话的 Markdown 文件/).waitFor();
    },
  },
  {
    file: "extra-settings-library-browser.png",
    light: true,
    start: "markdown-library",
    act: async (page) => {
      await openLibrarySettings(page);
      await page.getByRole("button", { name: "阅读会话库", exact: true }).click();
      await page.locator(".library-tree button[aria-expanded]").first().waitFor();
    },
  },
  {
    file: "extra-project-library-reader.png",
    light: true,
    start: "markdown-library",
    act: async (page) => {
      await openLibrary(page);
      await page.locator(".library-prose h1").first().waitFor();
    },
  },
  {
    file: "extra-library-reader-en.png",
    locale: "en-US",
    start: "markdown-library",
    act: async (page) => {
      await openLibrary(page, true);
      await page.locator(".library-author time").first().waitFor();
    },
  },
  {
    file: "extra-library-reader-narrow.png",
    start: "markdown-library",
    act: async (page) => {
      await openLibrary(page);
      await page.setViewportSize({ width: 600, height: 800 });
      await page.locator(".library-author time").first().waitFor();
    },
  },
  {
    file: "extra-library-reader-collapsed.png",
    start: "markdown-library",
    act: async (page) => {
      await openLibrary(page);
      await page.locator(".library-author time").first().waitFor();
      await page.getByRole("button", { name: "切换文件列表", exact: true }).click();
      await page.locator(".library-files").waitFor({ state: "hidden" });
    },
  },
  {
    file: "extra-library-reader-loading.png",
    start: "markdown-library",
    prepare: hold("libraryBody"),
    act: async (page) => {
      await openLibrary(page);
      await page.locator(".library-prose .skeleton").waitFor();
    },
  },
  {
    file: "extra-library-reader-failed.png",
    start: "markdown-library",
    prepare: failBusy("libraryBody"),
    act: async (page) => {
      await openLibrary(page);
      await page.getByText("无法读取会话文件，请检查文件是否存在及读取权限。", { exact: true }).waitFor();
    },
  },
];
