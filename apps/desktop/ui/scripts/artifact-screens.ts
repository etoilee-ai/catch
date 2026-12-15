import type { Page } from "@playwright/test";

import type { Shot } from "./screen-capture.ts";
import { openPage } from "./screen-navigation.ts";

/** The design sample, read by the real engine. */
export const server = "design";

const openArtifacts = openPage("资料");
const previewDocument = async (page: Page) => {
  await openArtifacts(page);
  await page
    .getByRole("button", { name: "Codex 适配器流式读取方案", exact: true })
    .locator(".artifact-path")
    .click();
  await page.getByRole("region", { name: "资料预览" }).getByRole("heading", { name: "问题" }).waitFor();
};

const previewReport = async (page: Page) => {
  await openArtifacts(page);
  await page.getByRole("button", { name: "Windows 打包问题排查" }).click();
  await page
    .getByRole("region", { name: "资料预览" })
    .getByRole("region", { name: "静态预览说明" })
    .waitFor();
};

async function searchBody(page: Page) {
  await openArtifacts(page);
  await page.getByRole("searchbox", { name: "搜索资料" }).fill("目标用户");
  await page.locator(".artifact-excerpt mark").first().waitFor();
}

export const shots: Shot[] = [
  {
    file: "extra-artifacts-search-loading.png",
    prepare: (engine) => engine.control({ method: "searchArtifacts", hold: true }),
    act: async (page) => {
      await openArtifacts(page);
      await page.getByRole("searchbox", { name: "搜索资料" }).fill("目标用户");
      await page.getByLabel("正在搜索资料").waitFor();
    },
  },
  {
    file: "extra-artifacts-search-failed.png",
    prepare: (engine) =>
      engine.control({
        method: "searchArtifacts",
        error: { kind: "failed", message: "Permission denied (os error 13)", retryable: true },
      }),
    act: async (page) => {
      await openArtifacts(page);
      await page.getByRole("searchbox", { name: "搜索资料" }).fill("目标用户");
      await page.getByText("无法搜索资料").waitFor();
    },
  },
  { file: "extra-artifacts-body.png", light: true, act: searchBody },
  {
    file: "extra-artifacts-body-preview.png",
    light: true,
    act: async (page) => {
      await searchBody(page);
      await page.locator(".artifact-open").filter({ hasText: "PRD.md" }).click();
      await page.locator("[data-reading-match]").waitFor();
      await page.mouse.move(0, 0);
    },
  },
  { file: "artifacts.png", light: true, act: openArtifacts },
  {
    file: "artifacts-tooltip.png",
    light: true,
    act: async (page) => {
      await openArtifacts(page);
      await page.getByRole("button", { name: "Codex 适配器流式读取方案" }).locator(".artifact-title").hover();
    },
  },
  {
    file: "extra-artifacts-preview-button-focus.png",
    act: async (page) => {
      await openArtifacts(page);
      // The optional missing-files menu can follow the type filter.
      await page.locator(".artifacts-filters").getByRole("button").last().focus();
      await page.keyboard.press("Tab");
      await page.getByRole("tooltip").filter({ hasText: "最后一次改它时，你说的" }).waitFor();
    },
  },
  { file: "extra-artifacts-preview.png", light: true, act: previewDocument },
  {
    file: "extra-artifacts-preview-table.png",
    light: true,
    act: async (page) => {
      await openArtifacts(page);
      await page.getByRole("button", { name: "issues.csv", exact: true }).click();
      await page.getByRole("region", { name: "资料预览" }).getByRole("table").waitFor();
    },
  },
  { file: "extra-artifacts-preview-web.png", light: true, act: previewReport },
  {
    file: "extra-artifacts-preview-web-source.png",
    act: async (page) => {
      await previewReport(page);
      await page.getByRole("radio", { name: "源码" }).click();
      await page
        .getByText(/shots\/1-npm-ci\.png/u)
        .first()
        .waitFor();
    },
  },
  {
    file: "extra-artifacts-preview-narrow.png",
    act: async (page) => {
      await page.setViewportSize({ width: 760, height: 800 });
      await previewDocument(page);
    },
  },
  {
    file: "extra-artifacts-narrow.png",
    act: async (page) => {
      await page.setViewportSize({ width: 760, height: 800 });
      await openArtifacts(page);
      await page.getByRole("button", { name: "打开关联会话" }).first().hover();
    },
  },
  {
    file: "extra-artifacts-project-menu.png",
    act: async (page) => {
      await openPage("资料")(page);
      await page.getByRole("button", { name: "所有项目", exact: true }).click();
    },
  },
];
