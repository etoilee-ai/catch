import type { Page } from "@playwright/test";
import { openStreamingConversation } from "./sample";
import { expect, startOver, test } from "./test";

async function expectMeasuredRows(page: Page) {
  await expect(page.locator(".transcript-row").first()).toBeVisible();
  await expect
    .poll(() =>
      page.locator(".transcript-row").evaluateAll((elements) => {
        const boxes = elements.map((element) =>
          (
            element as unknown as { getBoundingClientRect(): { top: number; bottom: number } }
          ).getBoundingClientRect(),
        );
        if (boxes.length < 2) return Infinity;
        return Math.max(...boxes.slice(1).map((box, index) => Math.abs(box.top - boxes[index]!.bottom)));
      }),
    )
    .toBeLessThanOrEqual(1);
}

for (const mode of ["精简", "完整", "只看我说的"]) {
  test(`remeasures ${mode} rows after returning from the Markdown library`, async ({ page }) => {
    await startOver({ start: "markdown-library" });
    await page.goto("/");
    await openStreamingConversation(page);
    await page.getByRole("radio", { name: mode, exact: true }).click();
    await expectMeasuredRows(page);

    for (let visit = 0; visit < 2; visit++) {
      await page.getByRole("button", { name: "阅读会话库" }).click();
      await expect(page.locator(".library-author").first()).toBeVisible();
      await page.getByRole("button", { name: "← 返回全部项目" }).click();
      await expectMeasuredRows(page);
      if (mode === "精简") {
        await page.locator(".tool-run > summary").first().click();
        await expectMeasuredRows(page);
        await page.locator(".tool-run > summary").first().click();
        await expectMeasuredRows(page);
      }
    }
  });
}
