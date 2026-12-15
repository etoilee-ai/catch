import { expect, test } from "./test";

for (const width of [1280, 760]) {
  test(`CSV preview shares column boundaries at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.goto("/");
    await page.getByRole("navigation", { name: "页面" }).getByRole("button", { name: "资料" }).click();
    await page.getByRole("button", { name: "issues.csv", exact: true }).click();
    const pane = page.getByRole("region", { name: "资料预览" });
    const table = pane.getByRole("table");
    await expect(table.getByRole("cell", { name: "两台电脑记录对不上", exact: true })).toBeVisible();
    const headers = await table.getByRole("columnheader").all();
    const rows = await table.getByRole("row").all();
    for (const row of rows.slice(1)) {
      const cells = await row.getByRole("cell").all();
      expect(cells).toHaveLength(headers.length);
      for (const [column, cell] of cells.entries()) {
        const header = await headers[column]!.boundingBox();
        const body = await cell.boundingBox();
        expect(body!.x).toBeCloseTo(header!.x, 0);
        expect(body!.width).toBeCloseTo(header!.width, 0);
      }
    }
    const bounds = await table.boundingBox();
    const panel = await pane.boundingBox();
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(panel!.x + panel!.width);
  });
}
