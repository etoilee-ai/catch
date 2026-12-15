import type { Page } from "@playwright/test";

import type { DevServerClient } from "../e2e-engine/dev-server.ts";
import type { Shot } from "./screen-capture.ts";
import {
  openSearch,
  openSourceSettings,
  openStreamingConversation,
  showAllProjects,
} from "./screen-navigation.ts";
import { emptyStore, failBusy, hold } from "./screen-prepare.ts";

/** The design sample on the real engine, which holds the reads each shot waits on (`/control`). */
export const server = "design";

/** Searches `first`, then holds the next search so the first one's answer shows while `catch` waits. */
const searchAfter = async (page: Page, engine: DevServerClient, first: string, waitFor: string) => {
  await openSearch(page);
  const box = page.getByRole("searchbox").first();
  await box.fill(first);
  await page.locator(waitFor).waitFor();
  await engine.control({ method: "search", hold: true });
  await box.fill("catch");
  await page.getByRole("status", { name: "正在搜索“catch”" }).waitFor();
};

export const shots: Shot[] = [
  {
    file: "extra-prompts-reading.png",
    light: true,
    prepare: hold("myPrompts"),
    act: async (page) => {
      await page.getByRole("button", { name: "我的提示词", exact: true }).click();
      await page.getByRole("list", { name: "正在读取提示词" }).waitFor();
    },
  },
  {
    file: "extra-prompts-read-failed.png",
    light: true,
    prepare: failBusy("myPrompts"),
    act: async (page) => {
      await page.getByRole("button", { name: "我的提示词", exact: true }).click();
      await page.getByText("读不到提示词", { exact: true }).waitFor();
    },
  },
  {
    file: "extra-home-activity-reading.png",
    light: true,
    prepare: hold("projectActivity"),
    act: async (page) => {
      await page.getByRole("img", { name: "正在读取活动" }).first().waitFor();
    },
  },
  {
    file: "extra-search-updating.png",
    light: true,
    act: (page, engine) => searchAfter(page, engine, "Codex", ".search-results"),
  },
  {
    file: "extra-search-updating-after-none.png",
    light: true,
    act: (page, engine) => searchAfter(page, engine, "没有这个词", ".search-none-title"),
  },
  {
    file: "extra-project-purpose-reading.png",
    light: true,
    prepare: hold("projectOverview"),
    act: async (page) => {
      await page.getByRole("button", { name: "catch-playground", exact: true }).first().click();
      await page.getByRole("status", { name: "正在读取项目描述" }).waitFor();
    },
  },
  {
    file: "extra-settings-purpose-reading.png",
    light: true,
    prepare: hold("projectOverview"),
    act: async (page) => {
      await openSourceSettings(page);
      await page.getByRole("button", { name: "「catch-playground」的更多操作" }).click();
      await page.getByRole("menuitem", { name: "改名称和颜色" }).click();
      const form = page.getByRole("form", { name: "改名称和颜色" });
      await form.getByRole("status", { name: "正在读取原来的描述" }).waitFor();
      await form.scrollIntoViewIfNeeded();
    },
  },
  {
    file: "extra-board-reading.png",
    light: true,
    prepare: hold("listArtifacts", "sessionActivity"),
    act: async (page) => {
      await showAllProjects(page);
      await page
        .getByRole("status", { name: "正在读取资料数 · 正在读取时间线" })
        .waitFor({ state: "attached" });
    },
  },
  {
    file: "extra-handoff-reading.png",
    light: true,
    prepare: hold("chatCapabilities", "sessionContext"),
    act: async (page) => {
      await openStreamingConversation(page);
      await page.getByRole("button", { name: "换个 Agent 接着做或复制上下文" }).click();
      await page.getByRole("menuitem", { name: "换个 Agent 接着做" }).click();
      await page.getByRole("status", { name: "正在读取上下文" }).waitFor();
    },
  },
  {
    file: "extra-rail-agents-reading.png",
    light: true,
    prepare: hold("listAgents"),
    act: async (page) => {
      await page.getByRole("button", { name: "正在读取 Agent" }).waitFor();
    },
  },
  {
    file: "extra-rail-projects-reading.png",
    light: true,
    prepare: hold("listProjects"),
    act: async (page) => {
      await page
        .getByRole("navigation", { name: "页面" })
        .getByRole("status", { name: "正在读取项目" })
        .waitFor();
    },
  },
  {
    file: "extra-settings-protected-folders-failed.png",
    light: true,
    prepare: failBusy("folderAccess"),
    act: async (page) => {
      await openSourceSettings(page);
      await page.getByText(/^读不到哪些项目在受保护的文件夹里/).scrollIntoViewIfNeeded();
    },
  },
  {
    file: "extra-no-projects-agents-reading.png",
    light: true,
    prepare: async (design) => {
      await emptyStore(design);
      await hold("listAgents")(design);
    },
    act: async (page) => {
      await page.getByRole("heading", { name: "还没有找到对话" }).waitFor();
    },
  },
];
