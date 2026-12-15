import type { Page } from "@playwright/test";
import { expect, test } from "./test";

/** Chooses a project, or every project, in the rail. */
const openProject = (page: Page, name: string) =>
  page.getByRole("navigation", { name: "页面" }).getByRole("button", { name, exact: true }).click();

test("keeps the archive menu usable in the narrowest window", async ({ page }) => {
  await page.setViewportSize({ width: 720, height: 520 });
  await page.goto("/");
  await openProject(page, "全部项目");

  const search = page.getByRole("searchbox", { name: "搜索对话" });
  const more = page.getByRole("button", { name: "更多选项" });
  const option = page.getByRole("menuitemcheckbox", { name: "显示已归档对话" });
  await expect(search).toBeInViewport({ ratio: 1 });
  await expect(search).toHaveAttribute("placeholder", "搜对话标题或你说过的话");
  // Leave room for the full search scope at the toolbar's 12.5px type size.
  await expect.poll(async () => (await search.boundingBox())?.width).toBeGreaterThanOrEqual(138);
  await expect(more).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole("radio", { name: "近 7 天" })).toBeInViewport({ ratio: 1 });
  await more.click();
  await expect(option).not.toBeChecked();
  await more.click();
  await expect(option).toHaveCount(0);
  await expect(more).toBeFocused();
  await more.click();
  await option.click();
  await expect(option).toBeChecked();
  await expect(page.getByText("已归档", { exact: true })).toBeVisible();

  await search.fill("签名证书");
  await more.click();
  await expect(option).toBeDisabled();
  await expect(page.getByText("清空搜索后可用")).toBeVisible();
  await option.click({ force: true });
  await page.keyboard.press("Escape");
  await expect(option).toHaveCount(0);
  await expect(more).toBeFocused();
});
