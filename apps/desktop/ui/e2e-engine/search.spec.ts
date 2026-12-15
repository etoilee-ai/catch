// The search page and the artifacts list on the real engine: full-text search, what each file's
// conversation said and the way back to it come from the Rust read models (ADR-0013).
import { expect, test } from "@playwright/test";

test.use({ timezoneId: "Asia/Shanghai" });

test.beforeEach(async ({ request }) => {
  const port = process.env.CATCH_ENGINE_PORT ?? "4180";
  expect((await request.post(`http://127.0.0.1:${port}/reset`)).status()).toBe(200);
});

test("preview a search hit, visit its source and return to the selected file", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "搜索", exact: true }).click();
  await page.getByRole("searchbox").fill("two-columns");
  const result = page
    .getByRole("list", { name: "资料" })
    .getByRole("button", { name: /checkout-two-columns/ });
  await expect(result.locator("mark")).toHaveText("two-columns");
  await result.click();
  const preview = page.getByRole("region", { name: "资料预览" });
  await expect(preview).toBeVisible();
  await expect(result).toHaveAttribute("aria-current", "true");
  await preview.getByRole("button", { name: "打开关联会话" }).click();
  await expect(page.getByRole("region", { name: "对话" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "storefront" })).toBeVisible();
  await page.getByRole("button", { name: "返回搜索结果" }).click();
  await expect(preview).toBeVisible();
  await expect(page.getByRole("searchbox")).toHaveValue("two-columns");
  await page.setViewportSize({ width: 760, height: 600 });
  await expect(result).toBeHidden();
  await page.keyboard.press("Escape");
  await expect(result).toBeFocused();
});

test("a conversation title leads to the conversation", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "搜索", exact: true }).click();
  await page.getByRole("searchbox").fill("两栏布局");
  const title = "结账页两栏布局";
  const result = page
    .getByRole("list", { name: "对话", exact: true })
    .getByRole("button", { name: /结账页两栏布局/ });
  await expect(result.locator("mark")).toHaveText("两栏布局");
  await result.click();
  await page.getByRole("button", { name: "专注对话" }).click();
  await expect(page.locator(".conversation-context").getByText(title, { exact: true })).toBeVisible();
});

test("find an artifact, see what was said when it was written, and go back to its conversation", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByRole("navigation", { name: "页面" }).getByRole("button", { name: "资料" }).click();
  await expect(page.getByRole("heading", { name: "资料" })).toBeVisible();
  const row = page.getByRole("listitem").filter({ hasText: "checkout-two-columns" });
  // This fixture records the write without a local file, so its history is shown on request.
  await expect(row).toHaveCount(0);
  await page.getByRole("button", { name: "更多选项" }).click();
  const missing = page.getByRole("menuitemcheckbox", { name: "显示找不到文件的资料" });
  await missing.click();
  await expect(missing).toHaveAttribute("aria-checked", "true");
  await missing.press("Escape");
  await expect(row).toBeVisible();
  await row.locator(".artifact-title").hover();
  const said = page.getByRole("tooltip").filter({ hasText: "最后一次改它时，你说的" });
  await expect(said).toContainText("结账页改成两栏：左侧购物车、右侧支付表单");

  await row.getByRole("button", { name: "打开关联会话" }).click();
  await expect(page.getByRole("heading", { name: "storefront" })).toBeVisible();
  await expect(page.getByRole("region", { name: "对话" })).toBeVisible();
});

test("a document is found by its extracted Chinese body with highlighted context", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  if (process.env.CATCH_SEARCH_CAPTURE) {
    await page.clock.setFixedTime(new Date("2026-11-17T16:38:00+08:00"));
  }
  await page.goto("/");
  await page.getByRole("button", { name: "搜索", exact: true }).click();
  await page.getByRole("searchbox").fill("中文资料预览");
  const categories = page.getByRole("group", { name: "搜索分类" });
  await categories.getByRole("button", { name: "资料", exact: true }).click();
  const result = page.getByRole("list", { name: "资料" }).getByRole("button", { name: /script-report.docx/ });
  await expect(result).toBeVisible({ timeout: 30_000 });
  await expect(result.locator("mark")).toHaveText("中文资料预览");
  await expect(result).toContainText("只读预览");
  if (process.env.CATCH_SEARCH_CAPTURE) {
    for (const theme of ["dark", "light"] as const) {
      await page.evaluate(
        (value) => (globalThis as unknown as Window).catchTheme.setPreference(value),
        theme,
      );
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      const path = testInfo.outputPath(`extra-search-body-${theme}.png`);
      await page.screenshot({ path, animations: "disabled" });
      await testInfo.attach(`extra-search-body-${theme}`, { path, contentType: "image/png" });
    }
  }
  await categories.getByRole("button", { name: "全部", exact: true }).click();
  await expect(result.locator("mark")).toHaveText("中文资料预览");
  await result.click();
  const pane = page.getByRole("region", { name: "资料预览" });
  await expect(pane.locator("[data-reading-match]")).toContainText("中文资料预览");
});
