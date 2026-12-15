// References in what the agent said open the file as it is now, through catch-chat on the real
// engine: in history and in the conversation reopened on the scripted agent.
import type { Page } from "@playwright/test";
import { continueHere, openConversation as open, titles } from "./conversation";
import { expect, test } from "./test";

async function openConversation(
  page: Page,
  title: string = titles.references,
  reference = /^预览文件：(adapter-streaming\/)*codex\.mjs:2$/u,
) {
  await open(page, title);
  await page.getByRole("button", { name: reference }).waitFor();
}

test("keeps calls and versions as code across continuation while real references still preview", async ({
  page,
}) => {
  await openConversation(page);
  const literals = ["console.log()", "1.2.3", "v1.2.3-beta+4"];
  for (const live of [false, true]) {
    if (live) await continueHere(page);
    for (const literal of literals) {
      await expect(page.getByRole("button", { name: `预览文件：${literal}`, exact: true })).toHaveCount(0);
      const code = page.getByText(literal, { exact: true });
      await expect(code).toHaveJSProperty("tagName", "CODE");
      await code.click();
      await expect(page.getByRole("dialog")).toHaveCount(0);
    }
    for (const filename of ["v1.2-notes.md", "1.2.3-linux.tar.gz"]) {
      await expect(page.getByRole("button", { name: `预览文件：${filename}`, exact: true })).toBeVisible();
    }
    const reference = page.getByRole("button", { name: "预览文件：codex.mjs:2", exact: true });
    await reference.click();
    const preview = page.getByRole("dialog", { name: "当前文件", exact: true });
    await expect(preview.locator("[data-line][data-selected-line]")).toHaveText(
      "for (const line of records) {",
    );
    await page.keyboard.press("Escape");
    await expect(preview).toHaveCount(0);
    await expect(reference).toBeFocused();
  }
});

test("opens the current file at its line in history and after continuation, then restores focus", async ({
  page,
}) => {
  await openConversation(page);
  const reference = page.getByRole("button", { name: "预览文件：codex.mjs:2", exact: true });
  await reference.focus();
  await reference.press("Enter");
  const preview = page.getByRole("dialog", { name: "当前文件", exact: true });
  await expect(preview).toBeVisible();
  await expect(preview.getByText("第 2 行", { exact: true })).toBeVisible();
  await expect(preview.locator("[data-line][data-selected-line]")).toHaveText(
    "for (const line of records) {",
  );
  await preview.getByRole("button", { name: "复制完整路径", exact: true }).click();
  await expect(preview.getByRole("status")).toHaveText("已复制完整路径");
  await page.keyboard.press("Escape");
  await expect(preview).toHaveCount(0);
  await expect(reference).toBeFocused();
  await expect(page.getByRole("radio", { name: "精简", exact: true })).toBeVisible();
  await continueHere(page);
  await reference.click();
  await expect(preview.locator("[data-line][data-selected-line]")).toHaveText(
    "for (const line of records) {",
  );
  await preview.getByRole("button", { name: "关闭文件预览", exact: true }).click();
  await page.getByRole("button", { name: "预览文件：docs/adapter-streaming.md#L3", exact: true }).click();
  await expect(preview.getByText("第 3 行", { exact: true })).toBeVisible();
  await expect(preview.locator("[data-line][data-selected-line]")).toHaveText("## 问题");
});

test("shows a missing-file reason with retry and retains the conversation after closing", async ({
  page,
}) => {
  // The agent named the file by its full path; it has been deleted since.
  const gone = /^预览文件：.*\/work\/gone\/codex\.mjs:2$/u;
  await openConversation(page, titles.gone, gone);
  await page.getByRole("button", { name: gone }).click();
  const preview = page.getByRole("dialog", { name: "当前文件", exact: true });
  await expect(preview.getByRole("alert")).toContainText("引用的文件已不存在");
  await preview.getByRole("button", { name: "重试", exact: true }).click();
  await expect(preview.getByRole("alert")).toContainText("引用的文件已不存在");
  await expect(preview.locator("pre")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("radio", { name: "精简", exact: true })).toBeVisible();
});

test("keeps long paths and the code viewport inside a narrow window", async ({ page }) => {
  await page.setViewportSize({ width: 720, height: 720 });
  await openConversation(page, titles.deep);
  const reference = page.getByRole("button", { name: /^预览文件：(adapter-streaming\/)*codex\.mjs:2$/u });
  const referenceBox = await reference.boundingBox();
  const messageBox = await page.locator(".message-text").filter({ has: reference }).boundingBox();
  expect((referenceBox?.x ?? 0) + (referenceBox?.width ?? 0)).toBeLessThanOrEqual(
    (messageBox?.x ?? 0) + (messageBox?.width ?? 0) + 1,
  );
  await reference.click();
  const preview = page.getByRole("dialog", { name: "当前文件", exact: true });
  await expect(preview.locator("[data-line][data-selected-line]")).toBeVisible();
  expect((await preview.locator(".file-reference-path").textContent())?.length).toBeGreaterThan(300);
  expect(
    await preview.locator("[data-code]").evaluate((element) => {
      const body = element as unknown as { scrollWidth: number; clientWidth: number };
      return body.scrollWidth > body.clientWidth;
    }),
  ).toBe(true);
  const bounds = await preview.boundingBox();
  expect(bounds?.x).toBeGreaterThanOrEqual(0);
  expect((bounds?.x ?? 0) + (bounds?.width ?? 0)).toBeLessThanOrEqual(720);
  await preview.getByRole("button", { name: "关闭文件预览", exact: true }).click();
  await expect(reference).toBeFocused();
});

// Claude Code's scratchpad is under the server's own temporary directory (content.json).
const screenshot = /^预览文件：.*\/scratchpad\/home\.png$/u;

test("previews a temporary screenshot in history and a connected runtime, then returns focus", async ({
  page,
}) => {
  await openConversation(page, titles.scratchpad, screenshot);
  for (const live of [false, true]) {
    if (live) await continueHere(page);
    const reference = page.getByRole("button", { name: screenshot });
    await reference.click();
    const preview = page.getByRole("dialog", { name: "当前文件", exact: true });
    const image = preview.getByRole("img", { name: "当前截图" });
    await expect(image).toBeVisible();
    await expect(image).toHaveJSProperty("naturalWidth", 2560);
    await expect(preview.locator("pre")).toHaveCount(0);
    await preview.getByRole("button", { name: "复制完整路径", exact: true }).click();
    await expect(preview.getByRole("status")).toHaveText("已复制完整路径");
    await page.keyboard.press("Escape");
    await expect(preview).toHaveCount(0);
    await expect(reference).toBeFocused();
  }
});

// The engine decodes a picture before the page sees it, so a cut-short one fails there; a picture
// the browser itself cannot show is FileReferenceImageRetry.test.tsx's.
test("reports a damaged screenshot and supports retry and close", async ({ page }) => {
  const broken = /^预览文件：.*\/scratchpad\/broken\.png$/u;
  await openConversation(page, titles.scratchpad, broken);
  const reference = page.getByRole("button", { name: broken });
  await reference.click();
  const preview = page.getByRole("dialog", { name: "当前文件", exact: true });
  await expect(preview.getByRole("alert")).toContainText("图片文件不完整或已损坏");
  await preview.getByRole("button", { name: "重试", exact: true }).click();
  await expect(preview.getByRole("alert")).toContainText("图片文件不完整或已损坏");
  await preview.getByRole("button", { name: "关闭文件预览", exact: true }).click();
  await expect(reference).toBeFocused();
});
