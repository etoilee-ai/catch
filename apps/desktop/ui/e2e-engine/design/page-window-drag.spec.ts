import { control, expect, test } from "./test";

test.use({
  userAgent:
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15",
});

test("prompts keep their drag target while reading and after a failed read", async ({ page }) => {
  await control({ method: "myPrompts", hold: true });
  await page.goto("/");
  await page.getByRole("button", { name: "我的提示词", exact: true }).click();
  await expect(page.getByRole("list", { name: "正在读取提示词" })).toBeVisible();
  const region = page.locator(".app-main .window-drag-region[data-tauri-drag-region]:visible");
  await expect(region).toBeInViewport();
  await control({ method: "myPrompts", error: { kind: "failed", message: "read failed" } });
  await expect(page.getByText("读不到提示词", { exact: true })).toBeVisible();
  await expect(region).toBeInViewport();
  await control({ method: "myPrompts" });
  await page.getByRole("button", { name: "重试", exact: true }).click();
  await expect(page.getByRole("heading", { name: "我的提示词", exact: true })).toBeVisible();
  await expect(region).toBeInViewport();
});

for (const width of [1100, 720]) {
  test(`every page exposes its top padding without covering controls at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 480 });
    await page.goto("/");
    for (const name of ["首页", "全部项目", "资料", "我的提示词", "设置", "来源与项目", "会话复用"]) {
      await page.getByRole("button", { name, exact: true }).click();
      const search = page.locator(".app-main input[type=search]").first();
      const hasSearch = ["全部项目", "资料", "我的提示词"].includes(name);
      if (hasSearch) await expect(search).toBeVisible();
      const region = page.locator(".app-main .window-drag-region[data-tauri-drag-region]:visible");
      await expect(region).toHaveCount(1);
      await expect(region).toBeInViewport();
      await expect
        .poll(() =>
          region.evaluate((element) => {
            const node = element as unknown as {
              ownerDocument: { elementFromPoint(x: number, y: number): unknown };
              getBoundingClientRect(): { x: number; y: number; width: number; height: number };
            };
            const box = node.getBoundingClientRect();
            return (
              node.ownerDocument.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2) === element
            );
          }),
        )
        .toBe(true);

      if (hasSearch) {
        await search.click();
        await expect(search).toBeFocused();
        await search.fill("Codex");
        await expect(search).toHaveValue("Codex");
        await search.fill("");
      }
      if (name === "首页") {
        const home = page.locator(".home");
        await expect
          .poll(() =>
            home.evaluate((node) => {
              const element = node as unknown as { scrollHeight: number; clientHeight: number };
              return element.scrollHeight > element.clientHeight;
            }),
          )
          .toBe(true);
        const initial = await region.boundingBox();
        await home.evaluate((node) => {
          (node as unknown as { scrollTop: number }).scrollTop = 100;
        });
        // The drag target scrolls away with the empty padding; it cannot intercept content below it.
        await expect
          .poll(async () => {
            const scrollTop = await home.evaluate(
              (node) => (node as unknown as { scrollTop: number }).scrollTop,
            );
            const moved = await region.boundingBox();
            return (
              scrollTop > 0 &&
              moved !== null &&
              initial !== null &&
              Math.abs(moved.y - initial.y + scrollTop) < 1
            );
          })
          .toBe(true);
      }
    }
  });
}
