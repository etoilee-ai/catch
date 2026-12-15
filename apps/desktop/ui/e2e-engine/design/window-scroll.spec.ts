import { expect, test } from "./test";

type ScrollBox = { scrollHeight: number; clientHeight: number; scrollTop: number };

test("scrolls a long home page inside the window while keeping the sidebar fixed", async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 480 });
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1, name: /^今天/ })).toBeVisible();
  const home = page.locator(".home");
  const rail = page.locator(".rail");
  const railBounds = await rail.boundingBox();

  await expect
    .poll(() =>
      home.evaluate((element) => {
        const view = element as unknown as ScrollBox;
        return view.scrollHeight > view.clientHeight;
      }),
    )
    .toBe(true);
  await home.hover();
  await page.mouse.wheel(0, 10000);
  await expect.poll(() => home.evaluate((el) => (el as unknown as ScrollBox).scrollTop)).toBeGreaterThan(0);
  await expect(page.locator(".home-rows > li").last()).toBeInViewport({ ratio: 1 });
  // At the end of the page, another wheel must not scroll the window behind it.
  await page.mouse.wheel(0, 10000);
  await expect.poll(() => rail.boundingBox()).toEqual(railBounds);
  await expect(page.getByRole("button", { name: "设置", exact: true })).toBeInViewport({ ratio: 1 });
  expect(
    await page.evaluate(() => {
      const browser = globalThis as unknown as {
        document: { scrollingElement: ScrollBox };
      };
      const root = browser.document.scrollingElement;
      return { overflow: root.scrollHeight - root.clientHeight, top: root.scrollTop };
    }),
  ).toEqual({ overflow: 0, top: 0 });
});
