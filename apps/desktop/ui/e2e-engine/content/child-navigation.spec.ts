import { titles } from "./conversation";
import { expect, test } from "./test";

for (const english of [false, true]) {
  test.describe(english ? "English child navigation" : "Chinese child navigation", () => {
    test.use({ locale: english ? "en-US" : "zh-CN" });

    test("keeps return and Find visible and reveals the current child's full name", async ({ page }) => {
      await page.setViewportSize({ width: 560, height: 800 });
      await page.goto("/");
      await page.getByRole("button", { name: english ? "All projects" : "全部项目", exact: true }).click();
      await page.getByRole("button", { name: new RegExp(`^${titles.streaming}`) }).click();
      const trigger = page.locator("[data-child-trigger]");
      await trigger.press("Enter");
      await page.getByRole("button", { name: /流式读取测试结果/ }).press("Enter");

      const navigation = page.getByRole("navigation", {
        name: english ? "Conversation hierarchy" : "会话层级",
      });
      const back = navigation.getByRole("button", {
        name: english ? "Back to main conversation" : "返回主会话",
      });
      const current = navigation.locator('[aria-current="location"]');
      const find = page.locator("[data-find-trigger]");
      await expect(back).toBeFocused();
      await expect(back).toHaveText(english ? "Main conversation" : "主会话");
      await expect(back.locator("svg")).toBeVisible();
      await expect(current).toContainText("流式读取测试结果");
      await expect(current).toHaveAccessibleDescription("");
      await expect(back).toBeInViewport({ ratio: 1 });
      await expect(find).toBeInViewport({ ratio: 1 });
      await expect(current).toHaveCSS("text-overflow", "ellipsis");
      if (english) {
        await expect
          .poll(() =>
            current.evaluate((element) => {
              const text = element as unknown as { scrollWidth: number; clientWidth: number };
              return text.scrollWidth > text.clientWidth;
            }),
          )
          .toBe(true);
      }
      await current.focus();
      const tooltip = navigation.getByRole("tooltip");
      await expect(tooltip).toHaveText(
        english ? "Subconversation 流式读取测试结果" : "子会话 流式读取测试结果",
      );
      await expect(tooltip).toBeInViewport({ ratio: 1 });
      const panel = (await page.locator(".conversation-pane").boundingBox())!;
      const nameTip = (await tooltip.boundingBox())!;
      expect(nameTip.x).toBeGreaterThanOrEqual(panel.x);
      expect(nameTip.x + nameTip.width).toBeLessThanOrEqual(panel.x + panel.width);
      await current.blur();
      await expect(tooltip).toBeHidden();
      await current.hover();
      await expect(tooltip).toBeVisible();
      const row = await back.boundingBox();
      const search = await find.boundingBox();
      expect(row!.y).toBeCloseTo(search!.y);
      await back.press("Enter");
      await expect(trigger).toBeFocused();
      await expect(page.getByRole("button", { name: /流式读取测试结果/ })).toBeHidden();
    });
  });
}
