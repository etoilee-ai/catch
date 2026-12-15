import { expect, startOver, test } from "./test";
import { openStreamingConversation } from "./sample";

test.beforeEach(async ({ page }) => {
  await startOver({ start: "markdown-library" });
  await page.goto("/");
  await openStreamingConversation(page);
  await page.getByRole("button", { name: "阅读会话库" }).click();
  await expect(page.locator(".library-author")).toHaveCount(4);
});

test("uses the selected conversation's product name when switching files", async ({ page }) => {
  const reply = page.locator('[data-role="assistant"] .library-author').first();
  await expect(reply).toContainText("Codex");
  await page.locator(".library-leaf").filter({ hasText: "主窗口改三栏布局" }).first().click();
  await expect(reply).toContainText("Claude Code");
});

test("keeps source and first day together, with two lines for long file titles", async ({ page }) => {
  const back = page.getByRole("button", { name: "← 返回全部项目" });
  await expect(back).toHaveText("");
  await expect(back.locator("svg")).toBeVisible();
  const source = page.locator(".library-intro p");
  await expect(source).toBeVisible();
  const day = page.locator(".library-document .message-day time").first();
  await expect
    .poll(async () => Math.abs((await source.boundingBox())!.y - (await day.boundingBox())!.y))
    .toBeLessThan(5);
  const first = page.locator(".library-message-group").first();
  await expect
    .poll(async () => (await first.boundingBox())!.y - (await source.boundingBox())!.y)
    .toBeLessThan(42);
  await expect(page.locator(".library-leaf").filter({ hasText: "主窗口改三栏布局" }).first()).toHaveCSS(
    "height",
    "28px",
  );
  const selected = page.locator(".library-leaf[aria-current] .library-row-label");
  await expect.poll(async () => (await selected.boundingBox())!.height).toBeGreaterThan(30);
  await expect.poll(async () => (await selected.boundingBox())!.height).toBeLessThan(48);
});

test("jumps between matching turns and restores file filtering", async ({ page }) => {
  const filter = page.getByRole("textbox", { name: "筛选标题或文件名" });
  await filter.fill("Codex");
  await page.getByRole("button", { name: "在正文中查找", exact: true }).click();
  const input = page.getByRole("searchbox", { name: "在正文中查找" });
  await input.fill("方案");
  const list = page.getByRole("navigation", { name: "正文匹配项" });
  const rows = list.getByRole("button");
  await expect(rows).toHaveCount(5);
  await expect(list.getByText("第 2 轮")).toBeVisible();
  await expect(rows.first()).toContainText("15:58");
  await input.press("Enter");
  await expect(rows.nth(1)).toHaveAttribute("aria-current", "location");
  await rows.last().click();
  await expect(page.locator("[data-reading-match]")).toContainText("方案写在");
  await expect(input).toBeFocused();
  await input.fill("41 个测试");
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText("16:19");
  await expect(rows.first().locator("small")).toContainText("Codex");
  await expect(page.locator(".library-progress")).toBeVisible();
  await page.getByRole("radio", { name: "会话文件" }).click();
  await expect(filter).toHaveValue("Codex");
  await page.getByRole("radio", { name: /匹配项/ }).click();
  await page.getByRole("button", { name: "回到查找前" }).click();
  await expect(list).toHaveCount(0);
  await expect(filter).toHaveValue("Codex");
  await expect(page.locator(".library-progress")).toBeHidden();
});

test("opens matches on demand with the file rail hidden", async ({ page }) => {
  await page.setViewportSize({ width: 400, height: 630 });
  await page.getByRole("button", { name: "在正文中查找", exact: true }).click();
  const input = page.getByRole("searchbox", { name: "在正文中查找" });
  await input.fill("方案");
  await page.getByRole("button", { name: "正文匹配项" }).click({ timeout: 4000 });
  const list = page.getByRole("navigation", { name: "正文匹配项" });
  await expect(list).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(list).toBeHidden();
  await expect(input).toBeVisible();
  await page.getByRole("button", { name: "正文匹配项" }).click();
  await list.getByRole("button").last().click();
  await expect(list).toBeHidden();
  await expect(page.locator("[data-reading-match]")).toContainText("方案写在");
  await input.press("Escape");
  await expect(input).toHaveCount(0);
});
