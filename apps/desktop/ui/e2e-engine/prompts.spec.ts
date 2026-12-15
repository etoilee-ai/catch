// Frequent prompts on the real engine: marking one is an edit the writer takes, and the list reads
// what the engine keeps (ADR-0013).
import { expect, test } from "@playwright/test";

test.beforeEach(async ({ request }) => {
  const port = process.env.CATCH_ENGINE_PORT ?? "4180";
  expect((await request.post(`http://127.0.0.1:${port}/reset`)).status()).toBe(200);
});

test("find something said before, mark it as frequent and copy it", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("navigation", { name: "页面" }).getByRole("button", { name: "我的提示词" }).click();
  await expect(page.getByRole("heading", { name: "我的提示词" })).toBeVisible();

  const said = "帮我写一个重命名照片的小脚本";
  await page.getByRole("searchbox", { name: "搜索提示词" }).fill("照片");
  const prompt = page.getByRole("listitem").filter({ hasText: said });
  await expect(prompt).toHaveCount(1);
  await prompt.getByRole("button", { name: "标记为常用" }).click();
  await expect(page.getByRole("status").filter({ hasText: "已标记为常用" })).toBeVisible();

  await page.getByRole("button", { name: "清除筛选" }).click();
  await page.getByRole("tab", { name: /^常用/ }).click();
  const marked = page.getByRole("listitem").filter({ hasText: said });
  await expect(marked.locator(".prompt-meta").getByText("手动标记")).toBeVisible();
  const copy = marked.getByRole("button", { name: "复制提示词" });
  await copy.click();
  await expect(marked.getByText("已复制", { exact: true })).toBeVisible();

  await marked.click({ button: "right" });
  const original = page.getByRole("menuitem", { name: "复制原文" });
  await expect(original).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(original).toHaveCount(0);
  await expect(copy).toBeFocused();

  await copy.press("Shift+F10");
  await expect(original).toBeFocused();
  await original.press("Enter");
  await expect(marked.getByText("已复制原文", { exact: true })).toBeVisible();
});
