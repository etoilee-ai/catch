import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { previewSamples } from "./sample";
import { expect, homeDir, test } from "./test";

test("missing files stay hidden until requested and retain their source conversation", async ({ page }) => {
  const path = join(await homeDir(), "Downloads/示例/client/catch-playground/docs/adapter-streaming.md");
  const contents = await readFile(path);
  await rm(path);
  await page.goto("/");
  const rail = page.getByRole("navigation", { name: "页面" });
  await rail.getByRole("button", { name: "资料", exact: true }).click();
  const missing = page.getByRole("button", { name: "adapter-streaming.md", exact: true });
  await expect(
    page.getByRole("button", { name: previewSamples.idempotentNoteTitle, exact: true }),
  ).toBeVisible();
  await expect(missing).toBeHidden();
  await page.getByRole("button", { name: "更多选项" }).click();
  const option = page.getByRole("menuitemcheckbox", { name: "显示找不到文件的资料" });
  await expect(option).toHaveAttribute("aria-checked", "false");
  await expect(option.locator("svg")).toHaveCount(0);
  await option.press("Enter");
  await expect(option).toHaveAttribute("aria-checked", "true");
  await expect(option.locator("svg")).toHaveCount(1);
  await expect(missing).toBeVisible();
  await option.press("Escape");
  await expect(page.getByRole("button", { name: "更多选项" })).toBeFocused();
  await missing.click();
  const preview = page.getByRole("region", { name: "资料预览" });
  await expect(preview.getByRole("status")).toContainText("移动或删除");
  await preview.getByRole("button", { name: "打开关联会话" }).click();
  await expect(page.getByRole("region", { name: "对话", exact: true })).toBeVisible();

  await rail.getByRole("button", { name: "资料", exact: true }).click();
  // Page state survives navigation; hiding a selected missing record also closes its preview.
  await page.getByRole("button", { name: "更多选项" }).click();
  await option.click();
  await expect(preview).toBeHidden();
  await expect(page.getByRole("menu")).toBeHidden();
  const search = page.getByRole("searchbox", { name: "搜索资料" });
  await expect(search).toBeFocused();
  await search.fill("adapter-streaming");
  await expect(missing).toBeHidden();
  await page.getByRole("button", { name: "查看找不到文件的记录" }).click();
  await expect(missing).toBeVisible();
  await expect(search).toHaveValue("adapter-streaming");
  await page.getByRole("button", { name: "更多选项" }).click();
  await option.click();
  await option.press("Escape");
  await expect(missing).toBeHidden();

  // A fresh list sees the restored file without any Catch write to the project.
  await writeFile(path, contents);
  await page.reload();
  await rail.getByRole("button", { name: "资料", exact: true }).click();
  await expect(
    page.getByRole("button", { name: previewSamples.streamingPlanTitle, exact: true }),
  ).toBeVisible();
});
