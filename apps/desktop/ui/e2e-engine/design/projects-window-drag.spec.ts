import type { Locator } from "@playwright/test";

import { control, expect, test } from "./test";

test.use({
  userAgent:
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15",
});

async function expectDragTarget(region: Locator) {
  await expect(region).toBeInViewport();
  await expect
    .poll(() =>
      region.evaluate((element) => {
        const target = element as unknown as {
          ownerDocument: {
            elementFromPoint(x: number, y: number): { hasAttribute(name: string): boolean } | null;
          };
          getBoundingClientRect(): { x: number; y: number; width: number; height: number };
        };
        const box = target.getBoundingClientRect();
        return target.ownerDocument
          .elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)
          ?.hasAttribute("data-tauri-drag-region");
      }),
    )
    .toBe(true);
}

test("All Projects keeps its drag target through reading, failure and recovery", async ({ page }) => {
  await control({ method: "listProjects", hold: true });
  await page.goto("/");
  await page.getByRole("button", { name: "全部项目", exact: true }).click();
  await expect(page.getByRole("list", { name: "正在读取会话" })).toBeVisible();
  const region = page.locator(".projects-page > [data-tauri-drag-region]");
  await expectDragTarget(region);
  await control({ method: "listProjects", error: { kind: "failed", message: "read failed" } });
  await expect(page.getByText("读不到对话", { exact: true })).toBeVisible();
  await expectDragTarget(region);
  await control({ method: "listProjects" });
  await page.getByRole("button", { name: "重试", exact: true }).click();
  await expectDragTarget(page.locator(".board-toolbar > [data-tauri-drag-region]"));
});

for (const width of [1100, 720]) {
  test(`conversation layouts retain a drag target when the toolbar is hidden at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 720 });
    await page.goto("/");
    await page.getByRole("button", { name: "全部项目", exact: true }).click();
    await page.getByRole("button", { name: /^把 Codex 适配器改成流式读取/ }).click();
    if (width === 1100) await page.locator(".conversation-focus-action button").click();
    await expect(page.locator(".board-toolbar")).toBeHidden();
    await expectDragTarget(page.locator(".conversation-header > [data-tauri-drag-region]"));
    if (width === 720) {
      await page.getByRole("button", { name: "会话列表", exact: true }).click();
      await expectDragTarget(page.locator(".board-return-to-chat > [data-tauri-drag-region]"));
      await page.getByRole("button", { name: "回到对话", exact: true }).click();
      await expectDragTarget(page.locator(".conversation-header > [data-tauri-drag-region]"));
    } else {
      await page.locator(".conversation-focus-action button").click();
      await expect(page.locator(".board-toolbar")).toBeVisible();
    }
  });
}
