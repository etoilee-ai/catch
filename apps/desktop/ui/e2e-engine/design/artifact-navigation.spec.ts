import { previewSamples } from "./sample";
import { expect, test } from "./test";

for (const from of ["preview", "row"] as const) {
  test(`returns to the filtered artifacts list from the ${from}'s conversation`, async ({ page }) => {
    await page.goto("/");
    await page.getByRole("button", { name: "资料", exact: true }).click();
    const search = page.getByRole("searchbox", { name: "搜索资料" });
    await search.fill(".md");
    await page.getByRole("button", { name: "所有项目", exact: true }).click();
    await page.getByRole("menuitemradio", { name: /^catch-playground/ }).click();
    await page.getByRole("button", { name: "所有类型", exact: true }).click();
    await page.getByRole("menuitemradio", { name: /^文档/ }).click();
    const title = page.getByRole("button", { name: previewSamples.streamingPlanTitle, exact: true });
    const preview = page.getByRole("region", { name: "资料预览" });
    if (from === "preview") await title.click();
    const origin = from === "preview" ? preview : page.getByRole("listitem").filter({ has: title });
    const link = origin.getByRole("button", { name: "打开关联会话" });
    await link.click();
    const back = page.getByRole("button", { name: "返回资料", exact: true });
    await expect(back).toBeFocused();
    await expect(page.getByRole("region", { name: "对话", exact: true })).toBeVisible();
    await expect(search).toBeHidden();

    await page.getByRole("button", { name: /^资料列表按天分组/ }).click();
    await page.getByRole("button", { name: "关闭，回到时间轴" }).click();
    await page.getByRole("button", { name: "设置", exact: true }).click();
    await page.getByRole("button", { name: "返回", exact: true }).click();
    await back.press("Enter");
    await expect(search).toHaveValue(".md");
    await expect(
      page.getByRole("main").getByRole("button", { name: "catch-playground", exact: true }),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "文档", exact: true })).toBeVisible();
    await expect(link).toBeFocused();
    await expect(preview).toBeVisible({ visible: from === "preview" });
    if (from === "preview") {
      await expect(preview.getByRole("heading", { name: "问题", exact: true })).toBeVisible();
      await expect(title).toHaveAttribute("aria-current", "true");
    }
  });
}

test("returns to the same list position through the rail and restores a narrow preview", async ({ page }) => {
  await page.setViewportSize({ width: 760, height: 560 });
  await page.goto("/");
  const artifacts = page.getByRole("navigation", { name: "页面" }).getByRole("button", { name: "资料" });
  await artifacts.click();
  const title = page.getByRole("button", { name: previewSamples.idempotentNoteTitle, exact: true });
  await title.scrollIntoViewIfNeeded();
  const list = page.locator(".artifacts-results");
  const position = () => list.evaluate((node) => (node as unknown as { scrollTop: number }).scrollTop);
  const initial = await position();
  expect(initial).toBeGreaterThan(0);
  await title.press("Enter");
  const preview = page.getByRole("region", { name: "资料预览" });
  const link = preview.getByRole("button", { name: "打开关联会话" });
  await link.press("Enter");
  await expect(page.getByRole("button", { name: "返回资料", exact: true })).toBeInViewport();
  await artifacts.click();
  await expect(preview).toBeVisible();
  await expect(link).toBeFocused();
  await preview.getByRole("button", { name: "关闭预览" }).click();
  await expect(title).toBeFocused();
  await expect.poll(position).toBeCloseTo(initial, 0);
  // A fresh project visit has no stale route back to the earlier artifact.
  await page.getByRole("button", { name: "全部项目", exact: true }).click();
  await expect(page.getByRole("button", { name: "返回资料", exact: true })).toHaveCount(0);
});

test("returning keeps the scrolled list when another artifact's preview is open", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 560 });
  await page.goto("/");
  await page.getByRole("button", { name: "资料", exact: true }).click();
  await page.getByRole("button", { name: previewSamples.streamingPlanTitle, exact: true }).click();
  const title = page.getByRole("button", { name: previewSamples.idempotentNoteTitle, exact: true });
  await title.scrollIntoViewIfNeeded();
  await title.click();
  const list = page.locator(".artifacts-results");
  const position = () => list.evaluate((node) => (node as unknown as { scrollTop: number }).scrollTop);
  const initial = await position();
  expect(initial).toBeGreaterThan(0);
  const preview = page.getByRole("region", { name: "资料预览" });
  const link = preview.getByRole("button", { name: "打开关联会话" });
  await link.click();
  await page.getByRole("button", { name: "返回资料", exact: true }).click();
  await expect(link).toBeFocused();
  await expect.poll(position).toBeCloseTo(initial, 0);
  await expect(
    preview.getByRole("heading", { name: previewSamples.idempotentNoteTitle }).first(),
  ).toBeVisible();
});

test("focuses artifact search after hiding the originating project", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "资料", exact: true }).click();
  const title = page.getByRole("button", { name: previewSamples.streamingPlanTitle, exact: true });
  await page
    .getByRole("listitem")
    .filter({ has: title })
    .getByRole("button", { name: "打开关联会话" })
    .click();
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await page.getByRole("button", { name: "来源与项目", exact: true }).click();
  const row = page
    .getByRole("list", { name: "项目", exact: true })
    .locator(":scope > li")
    .filter({ hasText: "catch-playground" });
  await row.getByRole("button", { name: /的更多操作$/ }).click();
  await row.getByRole("menuitem", { name: "不再显示这个项目" }).click();
  await row
    .getByRole("alertdialog", { name: "不再显示「catch-playground」？" })
    .getByRole("button", { name: "不再显示", exact: true })
    .click();
  await expect(row).toHaveCount(0);
  await page.getByRole("button", { name: "返回", exact: true }).click();
  await page.getByRole("button", { name: "全部项目", exact: true }).click();
  await page.getByRole("button", { name: "返回资料", exact: true }).click();
  await expect(title).toHaveCount(0);
  await expect(page.getByRole("searchbox", { name: "搜索资料" })).toBeFocused();
});
