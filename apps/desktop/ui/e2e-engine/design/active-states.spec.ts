import type { Locator } from "@playwright/test";
import { expect, test } from "./test";

function background(control: Locator) {
  return control.evaluate((element) => {
    const browser = globalThis as unknown as { getComputedStyle(node: unknown): { backgroundColor: string } };
    return browser.getComputedStyle(element).backgroundColor;
  });
}

for (const colorScheme of ["light", "dark"] as const) {
  test.describe(colorScheme, () => {
    test.use({ colorScheme, viewport: { width: 1118, height: 728 } });

    test("hover preserves the current project and conversation", async ({ page }) => {
      await page.goto("/");
      const project = page.getByRole("button", { name: "catch-playground", exact: true });
      await project.click();
      const conversation = page.getByRole("button", { name: /^把 Codex 适配器改成流式读取/ });
      await conversation.click();
      const row = page.locator('.tree-row[aria-current="true"]');
      await expect(row).toBeVisible();
      await page.mouse.move(0, 0);
      for (const current of [project, row]) {
        const selected = await background(current);
        await current.hover();
        await expect(current).toHaveCSS("background-color", selected);
      }
      const compact = page.getByRole("radio", { name: "精简" });
      await expect(compact).toBeChecked();
      await expect(compact).not.toHaveCSS("box-shadow", "none");
    });

    test("handoff fields keep focus inside the scroll area and restore reading mode on cancel", async ({
      page,
    }) => {
      await page.goto("/");
      await page.getByRole("button", { name: "catch-playground", exact: true }).click();
      await page.getByRole("button", { name: /^把 Codex 适配器改成流式读取/ }).click();
      const mine = page.getByRole("radio", { name: "只看我说的" });
      const count = page.locator(".question-count");
      await mine.click();
      await expect(count).toBeVisible();
      await page.getByRole("button", { name: "换个 Agent 接着做或复制上下文" }).click();
      await page.getByRole("menuitem", { name: "换个 Agent 接着做" }).click();
      const context = page.getByRole("textbox", { name: "编辑上下文" });
      await expect(context).toBeEnabled();
      await expect(mine).toBeHidden();
      await expect(count).toBeHidden();
      const target = page.getByRole("combobox", { name: "目标 Agent" });
      await target.focus();
      for (const field of [target, context, page.locator(".chat-instruction")]) {
        await expect(field).toBeFocused();
        await expect(field).toHaveCSS("outline-offset", "-2px");
        await field.press("Tab");
      }
      await page.getByRole("button", { name: "脱敏并预览" }).click();
      await expect(page.getByRole("heading", { name: "确认最终发送内容" })).toBeVisible();
      await expect(mine).toBeHidden();
      await expect(count).toBeHidden();
      await page.getByRole("button", { name: "返回编辑" }).click();
      await page.getByRole("button", { name: "取消", exact: true }).click();
      await expect(mine).toBeChecked();
      await expect(count).toBeVisible();
    });

    test("global search shows focus only while editing", async ({ page }) => {
      await page.goto("/");
      await page.getByRole("button", { name: "搜索", exact: true }).click();
      const input = page.getByRole("searchbox");
      await input.fill("Codex");
      const first = page.locator(".search-list button").first();
      const field = page.locator(".search-field");
      await expect(first).toBeVisible();
      await input.press("ArrowDown");
      await expect(first).toBeFocused();
      await expect(field).toHaveCSS("box-shadow", "none");
      await first.press("Escape");
      await expect(input).toBeFocused();
      await expect(field).not.toHaveCSS("box-shadow", "none");
    });
  });
}
