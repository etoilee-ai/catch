import { expect, startOver, test } from "./test";

test("keeps failed folder actions, copy feedback and mouse retries accessible", async ({ page }, info) => {
  await startOver({ start: "markdown-library" });
  await page.addInitScript(() => {
    let attempts = 0;
    Object.assign(globalThis, {
      catchNativeStandIn: {
        copyText: async () => {},
        openMarkdown: async () => {
          if (++attempts === 1)
            throw { kind: "failed", message: "folder permission denied", retryable: true };
        },
      },
    });
  });
  await page.goto("/");
  await page
    .getByRole("navigation", { name: "页面" })
    .getByRole("button", { name: "research", exact: true })
    .click();
  await page.getByRole("button", { name: "阅读会话库" }).click();
  const menu = page.getByRole("button", { name: "项目会话文件操作" });
  await menu.click();
  await page.getByRole("menuitem", { name: "打开会话文件夹" }).click();
  const failure = page.locator(".library-project-feedback");
  await expect(failure).toBeVisible();
  await menu.click();
  await page.getByRole("menuitem", { name: "复制项目上下文" }).click({ timeout: 3000 });
  const copy = page.locator(".copy-context-feedback");
  await expect(copy).toContainText("已打码");
  await expect(failure).toBeVisible();
  await menu.click();
  await page.screenshot({ path: info.outputPath("folder-failure-copy-and-menu.png") });
  await page.getByRole("menuitem", { name: "打开会话文件夹" }).click();
  await expect(failure).toHaveCount(0);
  await copy.getByRole("button", { name: "关闭复制提示" }).click();
  await expect(menu).toBeFocused();
});
