import type { Page } from "@playwright/test";
import type { Shot } from "./screen-capture.ts";
import { openPage } from "./screen-navigation.ts";

export const server = "design";

async function previewPrd(page: Page) {
  await openPage("资料")(page);
  await page.getByRole("button", { name: "Catch Playground MVP 产品需求文档", exact: true }).click();
  await page.getByRole("region", { name: "资料预览" }).getByRole("button", { name: "修改记录" }).waitFor();
}

export const shots: Shot[] = [
  { file: "extra-document-reading.png", light: true, act: previewPrd },
  {
    file: "extra-document-details.png",
    light: true,
    act: async (page) => {
      await previewPrd(page);
      await page.getByRole("button", { name: "文件详情", exact: true }).click();
    },
  },
  {
    file: "extra-artifact-history-reading.png",
    light: true,
    prepare: (engine) => engine.control({ method: "artifactHistory", hold: true }),
    act: async (page) => {
      await openPage("资料")(page);
      await page.getByRole("button", { name: "Catch Playground MVP 产品需求文档", exact: true }).click();
      await page.getByRole("list", { name: "正在读取修改记录" }).waitFor();
    },
  },
  {
    file: "extra-artifact-history-failed.png",
    light: true,
    prepare: (engine) =>
      engine.control({
        method: "artifactHistory",
        error: { kind: "failed", message: "Database read failed", retryable: false },
      }),
    act: async (page) => {
      await openPage("资料")(page);
      await page.getByRole("button", { name: "Catch Playground MVP 产品需求文档", exact: true }).click();
      await page.getByRole("alert").filter({ hasText: "读不到这份资料的修改记录" }).waitFor();
    },
  },
  {
    file: "extra-artifact-history-created-only.png",
    light: true,
    act: async (page) => {
      await openPage("资料")(page);
      await page.getByRole("button", { name: "Codex 适配器流式读取方案", exact: true }).click();
      await page
        .getByRole("region", { name: "资料预览" })
        .getByRole("heading", { name: "问题", exact: true })
        .waitFor();
    },
  },
  { file: "extra-artifact-history-source.png", light: true, act: previewPrd },
  {
    file: "extra-artifact-history-pending.png",
    light: true,
    prepare: (engine) => engine.control({ method: "artifactChanges", hold: true }),
    act: async (page) => {
      await previewPrd(page);
      await page.getByRole("button", { name: "修改记录", exact: true }).click();
      await page.getByRole("list", { name: "正在读取变更" }).waitFor();
    },
  },
  {
    file: "extra-artifact-history-error.png",
    light: true,
    prepare: (engine) =>
      engine.control({
        method: "artifactChanges",
        error: { kind: "failed", message: "Read error", retryable: false },
      }),
    act: async (page) => {
      await previewPrd(page);
      await page.getByRole("button", { name: "修改记录", exact: true }).click();
      await page.getByRole("alert").filter({ hasText: "读不到变更内容" }).waitFor();
    },
  },
  {
    file: "extra-artifact-history-diff.png",
    light: true,
    act: async (page) => {
      await previewPrd(page);
      await page.getByRole("button", { name: "修改记录", exact: true }).click();
      await page.getByRole("button", { name: /查看变更.*修改/ }).click();
    },
  },
  {
    file: "extra-artifact-history-open.png",
    light: true,
    act: async (page) => {
      await previewPrd(page);
      await page.getByRole("button", { name: "修改记录", exact: true }).click();
    },
  },
  {
    file: "extra-artifact-history-narrow.png",
    light: true,
    act: async (page) => {
      await page.setViewportSize({ width: 720, height: 800 });
      await previewPrd(page);
      await page.getByRole("button", { name: "修改记录", exact: true }).click();
    },
  },
  {
    file: "extra-artifact-history-return.png",
    light: true,
    act: async (page) => {
      await previewPrd(page);
      await page.getByRole("button", { name: "修改记录", exact: true }).click();
      await page.getByRole("button", { name: /查看变更.*修改/ }).click();
      await page.getByRole("button", { name: /查看原对话.*修改/ }).click();
      await page.locator("[data-prompt-target]").waitFor();
      await page.getByRole("button", { name: "返回资料", exact: true }).click();
      await page.getByText("上次查看", { exact: true }).waitFor();
      await page.locator(".artifact-diff").waitFor();
    },
  },
  {
    file: "extra-artifact-history-earlier.png",
    light: true,
    act: async (page) => {
      await previewPrd(page);
      await page.getByRole("button", { name: "修改记录", exact: true }).click();
      await page
        .getByRole("region", { name: "修改记录" })
        .getByRole("button", { name: /查看原对话.*创建/ })
        .click();
      await page.locator("[data-prompt-target]").waitFor();
    },
  },
];
