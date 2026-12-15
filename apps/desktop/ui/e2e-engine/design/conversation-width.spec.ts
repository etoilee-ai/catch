import type { Page } from "@playwright/test";

import { expectNextRow, expectVerticallyAligned } from "../support/alignment";
import { continueHere } from "../support/chat";
import { openStreamingConversation } from "./sample";
import { expect, test } from "./test";

/** Both sides keep the transcript's padding as the pane grows and shrinks. */
async function expectTranscriptFillsPane(page: Page) {
  const transcript = page.locator(".transcript");
  const timeline = page.locator(".transcript-line");
  await expect(timeline).toBeVisible();
  await expect
    .poll(async () => {
      const viewport = (await transcript.boundingBox())!;
      const line = (await timeline.boundingBox())!;
      const clientWidth = await transcript.evaluate(
        (element) => (element as unknown as { clientWidth: number }).clientWidth,
      );
      const left = line.x - viewport.x;
      const right = viewport.x + clientWidth - line.x - line.width;
      return Math.abs(right - left);
    })
    .toBeLessThanOrEqual(1);
  await expect
    .poll(() =>
      transcript.evaluate((element) => {
        const scroll = element as unknown as { clientWidth: number; scrollWidth: number };
        return scroll.scrollWidth - scroll.clientWidth;
      }),
    )
    .toBe(0);
}

for (const connected of [false, true]) {
  test(`${connected ? "connected" : "recorded"} messages fill the pane after resizing and focusing`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto("/");
    await openStreamingConversation(page);
    if (connected) await continueHere(page);

    for (const width of [1280, 1920, 2560]) {
      await page.setViewportSize({ width, height: 800 });
      await expectTranscriptFillsPane(page);
    }

    await page.getByRole("button", { name: "专注对话", exact: true }).click();
    await expectTranscriptFillsPane(page);
    await page.getByRole("button", { name: "还原分栏", exact: true }).click();
    await expectTranscriptFillsPane(page);

    await page.setViewportSize({ width: 720, height: 650 });
    await expectTranscriptFillsPane(page);
  });
}

test("a shorter action restores the segmented control without resizing the pane", async ({ page }) => {
  await page.setViewportSize({ width: 1001, height: 720 });
  await page.goto("/");
  await openStreamingConversation(page);
  const mode = page.locator(".conversation-header .segmented");
  const close = page.getByRole("button", { name: "关闭，回到时间轴", exact: true });
  const selector = page.getByRole("button", { name: "精简", exact: true });
  await expectVerticallyAligned(selector, close);
  await continueHere(page);
  await expect(selector).toHaveCount(0);
  await expectVerticallyAligned(mode, close);
  const menu = page.locator(".conversation-header .more-menu-trigger");
  await expectVerticallyAligned(mode, menu);
  await page.setViewportSize({ width: 720, height: 650 });
  await expectVerticallyAligned(mode, menu);
  await expectNextRow(close, mode);
});
