import { expect, test } from "./test";

test("show the sample data notice above the whole app and dismiss it until reload", async ({ page }) => {
  await page.goto("/?sample-preview");
  const notice = page.locator(".app-preview-notice");
  await expect(notice.getByText("浏览器预览 · 示例数据")).toBeVisible();

  // The app below it mounts once the engine answers; the notice then stays where it is.
  await expect
    .poll(() => notice.boundingBox())
    .toMatchObject({ x: 0, y: 0, width: page.viewportSize()?.width });
  const bounds = await notice.boundingBox();
  expect((await page.locator(".rail").boundingBox())?.y).toBe(bounds?.height);

  await notice.getByRole("button", { name: "关闭提示" }).click();
  await page.getByRole("button", { name: "全部项目", exact: true }).click();
  await expect(page.getByRole("heading", { name: "全部项目" })).toBeVisible();
  await expect(notice).toHaveCount(0);
  await page.reload();
  await expect(notice).toBeVisible();
});
