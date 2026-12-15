import type { Shot } from "./screen-capture.ts";
import { openPage, showAllProjects } from "./screen-navigation.ts";

/** The design sample, read by the real engine; the archive is the content fixture's. */
export const server = "design";

export const shots: Shot[] = [
  { file: "all-projects.png", light: true, act: showAllProjects },
  {
    file: "all-projects-artifact-preview.png",
    light: true,
    act: async (page) => {
      await showAllProjects(page);
      await page.getByRole("button", { name: /^Codex 适配器流式读取方案/ }).click();
    },
  },
  { file: "project.png", light: true, act: openPage("catch-playground") },
  {
    file: "extra-project-artifact-preview.png",
    light: true,
    act: async (page) => {
      await openPage("catch-playground")(page);
      await page.getByRole("button", { name: /^Codex 适配器流式读取方案/ }).click();
      await page.mouse.move(0, 0);
    },
  },
  {
    file: "extra-project-preview-unavailable.png",
    act: async (page) => {
      await openPage("catch-playground")(page);
      await page.getByRole("button", { name: /Catch v1 设计稿.*HTML/ }).click();
      await page.locator(".preview-note").getByRole("button", { name: "用默认应用打开" }).waitFor();
    },
  },
  {
    file: "extra-all-projects-more-options.png",
    light: true,
    // The content fixture's release project holds an archived Codex conversation.
    server: "content",
    act: async (page) => {
      await showAllProjects(page);
      await page.getByRole("button", { name: "更多选项", exact: true }).click();
      await page.getByRole("menuitemcheckbox", { name: "显示已归档对话" }).click();
      await page.getByRole("menuitemcheckbox", { name: "显示已归档对话", checked: true }).waitFor();
    },
  },
  {
    file: "extra-project-more-options-search.png",
    light: true,
    server: "content",
    act: async (page) => {
      await openPage("release")(page);
      await page.getByRole("searchbox", { name: "搜索对话" }).fill("签名证书");
      await page.getByRole("button", { name: "更多选项", exact: true }).click();
      await page.getByText("清空搜索后可用").waitFor();
    },
  },
  {
    file: "extra-project-artifact-tooltip.png",
    light: true,
    act: async (page) => {
      await showAllProjects(page);
      await page.getByRole("button", { name: /^Codex 适配器流式读取方案/ }).hover();
      await page.getByRole("tooltip").getByText("最后一次改它时，你说的").waitFor();
    },
  },
  {
    file: "extra-project-no-artifacts.png",
    act: async (page) => {
      await openPage("未归类")(page);
      await page.getByText("这个项目还没有写出文档、网页、表格或图片").waitFor();
    },
  },
  {
    file: "extra-all-projects-search.png",
    act: async (page) => {
      await showAllProjects(page);
      await page.getByRole("searchbox", { name: "搜索对话" }).fill("Codex");
    },
  },
  {
    file: "extra-project-search-quote.png",
    light: true,
    act: async (page) => {
      await showAllProjects(page);
      await page.getByRole("searchbox", { name: "搜索对话" }).fill("Codex");
      await page.getByRole("button", { name: /^写 MVP 的正式 PRD.*1 处/ }).hover();
      await page.getByRole("tooltip").filter({ hasText: "数据源可能还有其他 agent" }).waitFor();
    },
  },
  {
    file: "extra-all-projects-search-none.png",
    act: async (page) => {
      await showAllProjects(page);
      await page.getByRole("searchbox", { name: "搜索对话" }).fill("签名证书");
    },
  },
  {
    file: "extra-all-projects-week.png",
    act: async (page) => {
      await showAllProjects(page);
      await page.getByRole("radio", { name: "近 7 天" }).click();
    },
  },
  {
    file: "extra-all-projects-sheet-preview.png",
    act: async (page) => {
      await showAllProjects(page);
      await page.getByRole("button", { name: /^issues\.csv/ }).click();
    },
  },
];
