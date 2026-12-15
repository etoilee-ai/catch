import { control, expect, test } from "./test";

for (const platform of ["Macintosh; Intel Mac OS X 10_15_7", "Windows NT 10.0; Win64; x64"]) {
  test.describe(platform, () => {
    test.use({ userAgent: `Mozilla/5.0 (${platform}) AppleWebKit/605.1.15 Version/17.0 Safari/605.1.15` });

    test("retains the error view's original top margin and usable retry", async ({ page }) => {
      await control({ method: "myPrompts", error: { kind: "failed", message: "read failed" } });
      await page.goto("/");
      await page.getByRole("button", { name: "我的提示词", exact: true }).click();
      const failure = page.locator(".prompts-page .state");
      await expect(page.getByText("读不到提示词", { exact: true })).toBeVisible();
      await expect
        .poll(
          async () => {
            const box = await failure.boundingBox();
            const main = await page.locator(".app-main").boundingBox();
            return box && main ? box.y - main.y : null;
          },
          { timeout: 1500 },
        )
        .toBe(64);
      await control({ method: "myPrompts" });
      await page.getByRole("button", { name: "重试", exact: true }).click();
      await expect(page.getByRole("searchbox", { name: "搜索提示词" })).toBeVisible();
    });
  });
}
