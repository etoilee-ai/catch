import { titles } from "./conversation";
import { expect, test } from "./test";

test("a title-only result stays visible without a message count or source jump", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "全部项目", exact: true }).click();
  const search = page.getByRole("searchbox", { name: "搜索对话" });
  await search.fill("很长的方案");
  const result = page.getByRole("button", { name: new RegExp(`^${titles.large}`) });
  await expect(result.locator("mark")).toHaveText("很长的方案");
  await expect(result.locator(".tree-hits")).toHaveCount(0);
  await result.click();
  await expect(page.getByText("把方案写进 docs/plan.html，逐行列出来。", { exact: true })).toBeVisible();
  await expect(page.locator("[data-prompt-target]")).toHaveCount(0);
  await search.fill("");
  await expect(result.locator("mark")).toHaveCount(0);
});

test("title and body matches count only inputs and still locate the matching message", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "全部项目", exact: true }).click();
  const search = page.getByRole("searchbox", { name: "搜索对话" });
  await search.fill("方案");
  const result = page.getByRole("button", { name: new RegExp(`^${titles.large}`) });
  await expect(result.locator("mark")).toHaveText("方案");
  await expect(result.locator(".tree-hits")).toHaveText("1 处");
  await result.click();
  await expect(page.locator("[data-prompt-target]")).toContainText("把方案写进 docs/plan.html，逐行列出来。");
  await search.fill("逐行列出来");
  await expect(result.locator("mark")).toHaveCount(0);
  await expect(result.locator(".tree-hits")).toHaveText("1 处");
  await result.click();
  await expect(page.locator("[data-prompt-target]")).toContainText("逐行列出来");
});
