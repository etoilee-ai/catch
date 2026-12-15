import { focusWithKeyboard } from "../keyboard-focus";
import { previewSamples } from "./sample";
import { expect, test } from "./test";
import type { Page } from "@playwright/test";

/** Chooses a project, or every project, in the rail. */
const openProject = (page: Page, name: string) =>
  page.getByRole("navigation", { name: "页面" }).getByRole("button", { name, exact: true }).click();

test("scrolls project rows while keeping the other sidebar entries visible", async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 480 });
  await page.goto("/?sample-preview");

  const rail = page.getByRole("navigation", { name: "页面" });
  const projects = rail.getByRole("list", { name: "项目" });
  const lastProject = projects.getByRole("button", { name: "未归类" });
  const artifacts = rail.getByRole("button", { name: "资料" });
  const prompts = rail.getByRole("button", { name: "我的提示词" });
  const pinned = [
    rail.getByRole("button", { name: "首页" }),
    rail.getByText("项目", { exact: true }),
    artifacts,
    prompts,
    page.getByRole("button", { name: "设置", exact: true }),
  ];

  await expect(projects.getByRole("button", { name: "全部项目" })).toBeInViewport({ ratio: 1 });
  await expect(lastProject).not.toBeInViewport({ ratio: 1 });
  for (const entry of pinned) await expect(entry).toBeInViewport({ ratio: 1 });
  const positions = await Promise.all(pinned.map((entry) => entry.boundingBox()));

  await projects.hover();
  await page.mouse.wheel(0, 500);
  await expect(lastProject).toBeInViewport({ ratio: 1 });
  await expect.poll(() => Promise.all(pinned.map((entry) => entry.boundingBox()))).toEqual(positions);

  await lastProject.press("Enter");
  await expect(page.getByRole("heading", { name: "未归类" })).toBeVisible();
  await artifacts.click();
  await expect(page.getByRole("heading", { name: "资料" })).toBeVisible();
  await prompts.click();
  await expect(page.getByRole("heading", { name: "我的提示词" })).toBeVisible();
});

test("edits and reads a project description without moving the conversations", async ({ page }) => {
  await page.goto("/");
  await openProject(page, previewSamples.playgroundProject);
  const title = page.getByRole("heading", { name: previewSamples.playgroundProject, exact: true });
  const original = page.getByTitle("取自 README 的第一段");
  const search = page.getByRole("searchbox", { name: "搜索对话" });
  const conversations = page.getByRole("list", { name: "对话" });
  const edit = page.getByRole("button", { name: "编辑项目描述" });
  const editor = page.getByRole("dialog", { name: "编辑项目描述" });
  const purpose = editor.getByRole("textbox", { name: "这是做什么的" });
  const full = page.getByRole("button", { name: "查看全部" });
  const reader = page.getByRole("dialog", { name: "项目描述", exact: true });

  await title.click();
  await original.dblclick({ position: { x: 5, y: 10 } });
  const selection = () =>
    page.evaluate(() => {
      const browser = globalThis as unknown as { getSelection(): { toString(): string } | null };
      return browser.getSelection()?.toString() ?? "";
    });
  await expect.poll(selection).not.toBe("");
  await expect(editor).toHaveCount(0);
  await expect(full).toHaveCount(0);
  const positions = () => Promise.all([search.boundingBox(), conversations.boundingBox()]);
  await expect(conversations).toBeVisible();
  const initial = await positions();

  await edit.press("Enter");
  await expect(purpose).toBeFocused();
  await expect(original).toBeVisible();
  expect(await positions()).toEqual(initial);
  await purpose.fill("草稿");
  await title.click();
  await expect(purpose).toHaveValue("草稿");
  await editor.getByRole("button", { name: "取消" }).click();
  await expect(edit).toBeFocused();
  await expect(original).toBeVisible();
  expect(await positions()).toEqual(initial);

  await edit.click();
  await purpose.fill("先把会话收在一起");
  await purpose.press("Enter");
  await purpose.pressSequentially("Keep project context");
  await purpose.press("Enter");
  await purpose.pressSequentially("Resume a conversation");
  const saved = "先把会话收在一起\nKeep project context\nResume a conversation";
  await expect(purpose).toHaveValue(saved);
  await editor.getByRole("button", { name: "保存", exact: true }).click();
  await expect(editor).toHaveCount(0);
  await expect(page.locator(".project-band-purpose")).toHaveAttribute("title", "你写的");
  await expect(full).toBeVisible();
  expect(await positions()).toEqual(initial);

  await full.click();
  await expect(reader.getByText(saved)).toBeVisible();
  expect(await positions()).toEqual(initial);
  await page.keyboard.press("Escape");
  await expect(reader).toHaveCount(0);
  await expect(full).toBeFocused();

  await page.setViewportSize({ width: 720, height: 480 });
  await edit.click();
  await expect(editor).toBeInViewport({ ratio: 1 });
  await expect(purpose).toHaveValue(saved);
  await expect(full).toBeDisabled();
  await purpose.fill("简短说明");
  await purpose.press("Escape");
  await expect(editor).toHaveCount(0);
  await expect(edit).toBeFocused();
  await edit.click();
  await expect(purpose).toHaveValue(saved);
  await purpose.fill("简短说明");
  await editor.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.getByText("简短说明", { exact: true })).toBeVisible();
  await expect(full).toHaveCount(0);
});

test("explains what counts as an artifact when a project has none", async ({ page }) => {
  await page.goto("/");
  await openProject(page, "未归类");
  await expect(page.getByRole("list", { name: "对话" }).getByRole("button").first()).toBeVisible();
  await expect(page.getByText("代码和配置的改动不算资料，在对话里看")).toBeVisible();
});

test("the artifact title shows the last prompt before the write", async ({ page }) => {
  await page.goto("/");
  await openProject(page, previewSamples.playgroundProject);
  const artifact = page.getByRole("button", { name: /^Codex 适配器流式读取方案/ });
  await focusWithKeyboard(artifact);
  await expect(page.getByRole("tooltip")).toContainText("最后一次改它时，你说的");
  await expect(page.getByRole("tooltip")).toContainText("写出于");
  await artifact.press("Enter");
  await expect(page.getByRole("region", { name: "资料预览" })).toBeVisible();
});

test("the matched input and its time are visible before Enter locates it", async ({ page }) => {
  await page.goto("/");
  await openProject(page, "全部项目");
  await page.getByRole("searchbox", { name: "搜索对话" }).fill("Codex");
  const row = page.getByRole("button", { name: /^写 MVP 的正式 PRD.*1 处/ });
  const preview = page.getByRole("tooltip").filter({ hasText: "数据源可能还有其他 agent" });
  await row.hover();
  await expect(preview).toBeInViewport({ ratio: 1 });
  await expect(preview.locator("mark")).toHaveText("codex");
  await expect(preview).toContainText("20:10");
  await expect(preview).toContainText("点击对话查看原文");
  await page.mouse.move(0, 0);
  await expect(preview).toBeHidden();
  await focusWithKeyboard(row);
  await expect(preview).toContainText("回车查看原文");
  // Resizing can move the row out from under a stationary pointer. Focus stays on the row.
  await page.setViewportSize({ width: 760, height: 480 });
  await expect(preview).toBeInViewport({ ratio: 1 });
  await page.keyboard.press("Enter");
  await expect(preview).toBeHidden();
  await expect(page.locator("[data-prompt-target]")).toContainText("数据源可能还有其他 agent");
});
