import { diagnosticsCopyStandIn } from "./diagnostics-copy-native";
import { designNow, expect, startOver, test } from "./test";

for (const project of [true]) {
  test(`${project ? "project" : "home"} copy restores its button and removes the masking note`, async ({
    page,
  }) => {
    await diagnosticsCopyStandIn(page);
    await page.goto("/");
    if (project) await page.getByRole("button", { name: "catch-playground", exact: true }).click();
    await page.clock.install({ time: designNow });
    const copy = page.getByRole("button", {
      name: project ? "复制上下文" : "复制今天的对话清单",
      exact: true,
    });
    await copy.focus();
    await copy.press("Enter");
    await expect(copy).toHaveText("已复制");
    await expect(copy).toBeFocused();
    const note = page.locator(".copy-context-feedback");
    await expect(note).toContainText("已打码 0 处，粘贴前请检查");
    await expect
      .poll(async () => {
        const button = await copy.boundingBox();
        const popup = await note.boundingBox();
        return (
          button !== null &&
          popup !== null &&
          (project ? popup.y >= button.y + button.height : popup.y + popup.height <= button.y)
        );
      })
      .toBe(true);
    await page.mouse.move(0, 0);
    await page.clock.fastForward(3100);
    await expect(copy).toHaveText(project ? "复制上下文" : "复制今天的对话清单");
    await expect(note).toBeVisible();
    await page.clock.fastForward(3100);
    await expect(note).toHaveCount(0);
    await expect(copy).toBeFocused();
  });
}

test("hover keeps the masking note paused after keyboard focus leaves it", async ({ page }) => {
  await startOver({ start: "markdown-library" });
  await diagnosticsCopyStandIn(page);
  await page.goto("/");
  await page.getByRole("button", { name: "阅读今天的对话", exact: true }).click();
  await page.clock.install({ time: designNow });
  const copy = page.getByRole("button", { name: "今日会话操作", exact: true });
  await copy.click();
  await page.getByRole("menuitem", { name: "复制今天的对话清单", exact: true }).click();
  const note = page.locator(".copy-context-feedback");
  await expect(note).toBeVisible();
  await note.hover();
  await note.getByRole("button", { name: "关闭复制提示" }).focus();
  await copy.focus();
  await page.clock.fastForward(7000);
  await expect(note).toBeVisible();
  await page.mouse.move(0, 0);
  await page.clock.fastForward(6100);
  await expect(note).toHaveCount(0);
});

test("project copy failure stays until dismissed, returns focus, and supports a fresh retry", async ({
  page,
}) => {
  await diagnosticsCopyStandIn(page, "failed");
  await page.goto("/");
  await page.getByRole("button", { name: "catch-playground", exact: true }).click();
  await page.clock.install({ time: designNow });
  const copy = page.getByRole("button", { name: "复制上下文", exact: true });
  await copy.click();
  const failure = page.locator(".copy-context-feedback");
  await expect(failure).toHaveAttribute("role", "alert");
  await page.clock.fastForward(60000);
  await expect(failure).toBeVisible();
  await expect(page.getByText("clipboard locked", { exact: true })).toHaveCount(0);
  await failure.getByRole("button", { name: "详情", exact: true }).click();
  await expect(failure.getByText("clipboard locked", { exact: true })).toBeVisible();
  await failure.getByRole("button", { name: "关闭复制提示" }).click();
  await expect(failure).toHaveCount(0);
  await expect(copy).toBeFocused();
  await page.evaluate(() => sessionStorage.setItem("diagnostic-copy-state", "ready"));
  await copy.press("Enter");
  await expect(copy).toHaveText("已复制");
  await expect(page.locator(".copy-context-feedback")).toHaveAttribute("role", "status");
});

test.describe("narrow English copy feedback", () => {
  test.use({ locale: "en-US", viewport: { width: 720, height: 720 } });
  test("keeps the home masking note inside the content column", async ({ page }) => {
    await startOver({ start: "markdown-library" });
    await diagnosticsCopyStandIn(page);
    await page.goto("/");
    await page.getByRole("button", { name: "Read today's conversations", exact: true }).click();
    await page.getByRole("button", { name: "Today's conversation actions", exact: true }).click();
    await page.getByRole("menuitem", { name: "Copy today's conversation list", exact: true }).click();
    const note = page.locator(".copy-context-feedback");
    await expect(note).toContainText("0 secrets masked. Check before pasting.");
    await expect(note).toBeInViewport({ ratio: 1 });
  });
});
