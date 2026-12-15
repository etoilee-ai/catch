import { expect, test } from "@playwright/test";

test.beforeEach(async ({ request }) => {
  const port = process.env.CATCH_ENGINE_PORT ?? "4180";
  expect((await request.post(`http://127.0.0.1:${port}/reset`)).status()).toBe(200);
});

for (const extension of ["pdf", "docx", "xlsx", "pptx"]) {
  test(`script-generated ${extension} is listed, searchable and previewable`, async ({ page }) => {
    await page.goto("/");
    await page
      .getByRole("navigation", { name: "页面" })
      .getByRole("button", { name: "资料", exact: true })
      .click();
    const name = `script-report.${extension}`;
    const file = page.getByRole("button", { name, exact: true });
    await expect(file).toBeVisible();
    await expect(file.locator("xpath=ancestor::li").getByText("会话期间出现", { exact: true })).toBeVisible();
    await page.getByRole("searchbox", { name: "搜索资料" }).fill(name);
    await file.click();
    const preview = page.getByRole("region", { name: "资料预览" });
    await expect(preview.getByText("会话期间出现", { exact: true })).toBeVisible();
    await expect(
      preview.getByText(extension === "xlsx" ? "中文商品" : "中文资料预览", { exact: false }).first(),
    ).toBeVisible();
    // Global search also uses the real engine's filename projection.
    const port = process.env.CATCH_ENGINE_PORT ?? "4180";
    const found = await page.request.post(`http://127.0.0.1:${port}/api/search`, { data: { query: name } });
    const result = await found.json();
    expect(result.ok.artifacts).toEqual(
      expect.arrayContaining([expect.objectContaining({ name, source: "session_window" })]),
    );
  });
}
