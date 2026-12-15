import type { Locator } from "@playwright/test";

import { diagnosticsCopyStandIn } from "./diagnostics-copy-native";
import { previewSamples } from "./sample";
import { expect, test } from "./test";

test.use({
  userAgent:
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15",
});

/** Check the actual mouse target: Tauri's bare drag attribute does not include descendants. */
const hitsDragRegion = (root: Locator, point: { x: number; y: number }) =>
  root.evaluate((element, position) => {
    const doc = (
      element as unknown as {
        ownerDocument: {
          elementFromPoint(x: number, y: number): { hasAttribute(name: string): boolean } | null;
        };
      }
    ).ownerDocument;
    return doc.elementFromPoint(position.x, position.y)?.hasAttribute("data-tauri-drag-region") ?? false;
  }, point);

for (const width of [1100, 720]) {
  test(`keeps a continuous macOS title drag region and usable controls at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 720 });
    await diagnosticsCopyStandIn(page);
    await page.goto("/");
    await page.getByRole("button", { name: previewSamples.playgroundProject, exact: true }).click();

    const band = page.locator(".project-band");
    const title = band.getByRole("heading", { name: previewSamples.playgroundProject, exact: true });
    const square = band.locator(".project-band-square");
    const copy = band.getByRole("button", { name: "复制上下文", exact: true });
    await expect(title).toBeVisible();
    for (const target of [title, square]) {
      await expect
        .poll(async () => {
          const box = await target.boundingBox();
          return box !== null && hitsDragRegion(band, { x: box.x + 2, y: box.y + box.height / 2 });
        })
        .toBe(true);
    }
    await expect
      .poll(async () => {
        const box = await band.boundingBox();
        const heading = await title.boundingBox();
        if (box === null || heading === null) return false;
        const points = [
          { x: box.x + 5, y: heading.y + heading.height / 2 },
          { x: box.x + box.width / 2, y: box.y + 5 },
          { x: box.x + box.width - 5, y: heading.y + heading.height / 2 },
        ];
        return (await Promise.all(points.map((point) => hitsDragRegion(band, point)))).every(Boolean);
      })
      .toBe(true);

    // The browser can verify selection and hit testing; native window movement is checked on macOS.
    const selection = () =>
      page.evaluate(() => {
        const browser = globalThis as unknown as { getSelection(): { toString(): string } | null };
        return browser.getSelection()?.toString() ?? "";
      });
    const box = await title.boundingBox();
    if (box === null) throw new Error("project title is not laid out");
    await page.mouse.move(box.x + 5, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + 100, box.y + box.height / 2, { steps: 8 });
    await page.mouse.up();
    await expect.poll(selection).toBe("");

    await copy.locator("svg").click();
    await expect(copy).toHaveText("已复制");
    const description = band.locator(".project-band-purpose");
    await description.dblclick({ position: { x: 20, y: 10 } });
    await expect.poll(selection).not.toBe("");
    await band.getByRole("button", { name: "编辑项目描述" }).click();
    const editor = band.getByRole("dialog", { name: "编辑项目描述" });
    const input = editor.getByRole("textbox", { name: "这是做什么的" });
    await input.fill("拖动窗口时保留编辑能力");
    await expect(input).toHaveValue("拖动窗口时保留编辑能力");
    await editor.getByRole("button", { name: "取消", exact: true }).click();
    await expect(editor).toHaveCount(0);
  });
}
