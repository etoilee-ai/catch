// Office documents a command wrote, converted for preview by the engine: the readable formats, and
// the files it cannot read with the facts and the way out it gives. A conversion that runs too
// long or waits for another, and a truncated one, have no deterministic trigger on the engine;
// tests/ArtifactPreviewPane.test.tsx and tests/errors.test.ts hold those states.
import type { Page } from "@playwright/test";
import { expect, test } from "./test";

async function preview(page: Page, name: string) {
  await page.goto("/");
  await page.getByRole("navigation", { name: "页面" }).getByRole("button", { name: "资料" }).click();
  await page.getByRole("button", { name, exact: true }).click();
  return page.getByRole("region", { name: "资料预览" });
}

for (const format of ["docx", "xlsx", "pptx", "pdf"]) {
  test(`reads ${format} as a document in the artifacts pane`, async ({ page }) => {
    const pane = await preview(page, `adapter-streaming.${format}`);
    await expect(pane.getByText(format === "xlsx" ? "中文商品" : "中文资料预览").first()).toBeVisible();
    await expect(pane.locator(".preview-ext")).toHaveText(format.toUpperCase());
    await expect(
      pane.getByText(format === "xlsx" ? /公式使用已保存的结果/ : /不保留原版式及图片/),
    ).toBeVisible();
    await pane.getByRole("button", { name: "用默认应用打开" }).first().click();
    await expect(pane).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(pane).toBeHidden();
  });
}

for (const [name, reason, size] of [
  ["encrypted.pdf", "文件受密码保护", "14,425 字节"],
  ["scanned.pdf", "无法提取文字的页面", "2,848 字节"],
  ["broken.docx", "无法转换这份文档", "764 字节"],
] as const) {
  test(`shows file details and external-open recovery for ${name}`, async ({ page }) => {
    const card = (await preview(page, name)).locator(".document-preview-card");
    await expect(card.getByRole("status")).toContainText(reason);
    await expect(card.getByText(name, { exact: true })).toBeVisible();
    await expect(card.getByText(size)).toBeVisible();
    await expect(card.getByText("修改时间")).toBeVisible();
    await card.getByRole("button", { name: "用默认应用打开" }).click();
    if (name === "broken.docx") {
      await card.getByRole("button", { name: "重试预览" }).click();
      await expect(card.getByRole("status")).toContainText(reason);
    }
  });
}
