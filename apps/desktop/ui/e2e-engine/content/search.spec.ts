import { expect, test } from "./test";

test("discloses the limit when the category omits older hits", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "搜索", exact: true }).click();
  const search = page.getByRole("main");
  await search.getByRole("searchbox").fill("流式读取");
  await search.getByRole("button", { name: "查看更多「你说过的话」结果" }).click();

  await expect(search.getByText("仅显示最近 50 条。可用更具体的关键词缩小范围。")).toBeVisible();
  await expect(search.getByRole("list", { name: "你说过的话" }).getByRole("listitem")).toHaveCount(50);
  await search.getByRole("group", { name: "搜索分类" }).getByRole("button", { name: "资料" }).click();
  await expect(search.getByText("仅显示最近 50 条。可用更具体的关键词缩小范围。")).toHaveCount(0);
  await expect(search.getByRole("list", { name: "资料" }).getByRole("listitem").first()).toBeVisible();
});
