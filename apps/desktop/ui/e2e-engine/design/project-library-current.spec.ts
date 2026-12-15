import type { LibraryFolders } from "../../src/api";
import { unlink } from "node:fs/promises";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import { call, expect, startOver, test } from "./test";
import { codexSessions } from "./sample";
import { settled } from "../support/settle";

async function browseProject(page: Page) {
  await settled(page);
  await page.getByRole("button", { name: "阅读会话库" }).click();
}

async function prepareProject(page: Page) {
  await startOver({ start: "markdown-library" });
  const [project, relative] = (await call("libraryConversation", {
    agent: "codex",
    sessionId: codexSessions.streaming,
  })) as [string, string];
  const folder = relative.split("/")[0]!;
  const files = (await call("libraryDocuments", { folder })) as string[];
  const previous = files.find((file) => file !== relative.split("/")[1])!;
  expect(previous).toBeTruthy();
  await page.goto("/");
  await page
    .getByRole("navigation", { name: "页面" })
    .getByRole("button", { name: "catch-playground", exact: true })
    .click();
  await browseProject(page);
  await page.getByRole("button", { name: previous, exact: true }).click();
  await expect(page.locator(".library-prose")).not.toBeEmpty();
  await page.getByRole("button", { name: "← 返回 catch-playground" }).click();
  await page.getByRole("button", { name: /^把 Codex 适配器改成流式读取/ }).click();
  await expect(page.getByRole("region", { name: "对话" })).toBeVisible();
  return { project, relative, previous };
}

test("opens the viewed conversation from the project reader entry instead of its previous Markdown", async ({
  page,
}) => {
  const { project, relative } = await prepareProject(page);
  await browseProject(page);
  const selected = page.locator(".library-leaf[aria-current]");
  await expect(selected).toHaveAttribute("aria-label", relative.split("/")[1]!);
  await expect(selected).toBeInViewport();
  await expect(page.locator(".library-tree button[aria-expanded]")).toHaveCount(1);
  await expect(page.locator(".library-prose")).not.toBeEmpty();
  await expect
    .poll(async () => {
      const listing = (await call("libraryFolders", { project })) as LibraryFolders;
      return [listing.folders.map((folder) => folder.path), listing.initial];
    })
    .toEqual([[relative.split("/")[0]], relative.split("/")[0]]);
  await page.getByRole("button", { name: "← 返回 catch-playground" }).click();
  await expect(page.getByRole("button", { name: "阅读会话库" })).toBeFocused();
  await expect(page.getByRole("region", { name: "对话" })).toBeVisible();
});

for (const narrow of [false, true]) {
  test(`keeps project files available when the viewed Markdown is missing (${narrow ? "narrow" : "wide"})`, async ({
    page,
  }) => {
    const { relative, previous } = await prepareProject(page);
    await call("setMarkdownGeneration", { enabled: false });
    const root = (await call("markdownLibrary")) as string;
    await unlink(join(root, relative));
    await browseProject(page);
    if (narrow) await page.setViewportSize({ width: 600, height: 800 });
    await expect(page.getByText(/没能读取当前会话的 Markdown 文件/)).toBeVisible();
    await expect(page.getByText("conversation file missing", { exact: true })).toHaveCount(0);
    await expect(page.locator(".library-leaf[aria-current]")).toHaveCount(0);
    if (narrow) await page.getByRole("button", { name: "切换文件列表" }).click();
    await page.getByRole("button", { name: previous, exact: true }).click();
    await expect(page.locator(".library-prose")).not.toBeEmpty();
    await expect(page.getByText(/没能读取当前会话的 Markdown 文件/)).toHaveCount(0);
  });
}
