import { call, expect, startOver, test } from "./test";
import { codexSessions, openStreamingConversation, streamingAgent } from "./sample";

for (const start of ["全部项目"]) {
  test(`reads the full library from ${start} and restores its entry focus`, async ({ page }) => {
    await startOver({ start: "markdown-library" });
    await page.goto("/");
    await page
      .getByRole("navigation", { name: "页面" })
      .getByRole("button", { name: start, exact: true })
      .click();
    const entry = page.getByRole("button", { name: "阅读会话库", exact: true });
    await expect(entry).toHaveText("");
    await entry.hover();
    await expect(page.getByRole("tooltip").filter({ hasText: "阅读会话库" })).toBeInViewport({ ratio: 1 });
    await entry.click();
    await expect.poll(() => page.locator(".library-tree button[aria-expanded]").count()).toBeGreaterThan(1);
    await expect(page.getByRole("button", { name: "项目会话文件操作" })).toHaveCount(0);
    await page.getByRole("button", { name: `← 返回${start}` }).click();
    await expect(entry).toBeFocused();
  });
}

test("keeps the complete library available while locating the viewed conversation", async ({ page }) => {
  await startOver({ start: "markdown-library" });
  await page.goto("/");
  await openStreamingConversation(page);
  await expect(page.getByRole("button", { name: "会话操作" })).toHaveCount(0);
  await expect(page.getByRole("menuitem", { name: "打开 Markdown" })).toHaveCount(0);
  await page.getByRole("button", { name: "阅读会话库" }).click();
  await expect(page.locator(".library-leaf[aria-current]")).toBeInViewport();
  await expect.poll(() => page.locator(".library-tree button[aria-expanded]").count()).toBeGreaterThan(1);
  await expect(page.locator(".library-prose .library-author").first()).toBeVisible();
  await page.getByRole("button", { name: "← 返回全部项目" }).click();
  await expect(page.getByRole("region", { name: "对话" })).toBeVisible();
});

test("only the folder icon responds to hover and opens the saved location", async ({ page }) => {
  await startOver({ start: "markdown-library" });
  await page.addInitScript(() => {
    Object.assign(globalThis, {
      catchNativeStandIn: {
        openMarkdown: async (...scope: unknown[]) =>
          sessionStorage.setItem("folder-open", JSON.stringify(scope)),
      },
    });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await page.getByRole("button", { name: "会话复用", exact: true }).click();
  const folder = page.getByRole("button", { name: /在(?: Finder |文件资源管理器)中打开会话库/ });
  await expect(folder).toHaveText("");
  await expect.poll(async () => (await folder.boundingBox())?.width).toBe(28);
  const background = () =>
    folder.evaluate((button) => {
      const browser = globalThis as unknown as {
        getComputedStyle(element: unknown): { backgroundColor: string };
      };
      return browser.getComputedStyle(button).backgroundColor;
    });
  await page.mouse.move(0, 0);
  const normal = await background();
  await folder.hover();
  await expect.poll(background).not.toBe(normal);
  const path = page.locator(".markdown-location-path");
  const box = await path.boundingBox();
  if (!box) throw new Error("Saved path is not laid out");
  await path.hover({ position: { x: box.width - 2, y: box.height / 2 } });
  await expect.poll(background).toBe(normal);
  await path.click({ position: { x: box.width - 2, y: box.height / 2 } });
  expect(await page.evaluate(() => sessionStorage.getItem("folder-open"))).toBeNull();
  await folder.click();
  await expect
    .poll(() => page.evaluate(() => sessionStorage.getItem("folder-open")))
    .toBe("[null,null,null]");
});

for (const layout of ["narrow", "focus", "list"]) {
  test(`keeps one reading entry in the ${layout} conversation layout`, async ({ page }) => {
    await startOver({ start: "markdown-library" });
    await page.goto("/");
    await openStreamingConversation(page);
    if (layout === "focus") await page.getByRole("button", { name: "专注对话", exact: true }).click();
    else {
      await page.setViewportSize({ width: 600, height: 800 });
      if (layout === "list") await page.getByRole("button", { name: "会话列表", exact: true }).click();
    }
    const entry = page.getByRole("button", { name: "阅读会话库", exact: true });
    await expect(entry).toHaveCount(1);
    await entry.click();
    await expect(page.locator(".library-prose .library-author").first()).toBeVisible();
    if (layout !== "focus") {
      await page.getByRole("button", { name: "切换文件列表", exact: true }).click();
    }
    await expect(page.locator(".library-leaf[aria-current]")).toBeVisible();
    await expect.poll(() => page.locator(".library-tree button[aria-expanded]").count()).toBeGreaterThan(1);
    await page.getByRole("button", { name: "← 返回全部项目" }).click();
    await expect(entry).toBeFocused();
  });
}

test("reads saved pending-group conversations from a single scoped entry", async ({ page }) => {
  test.skip(process.platform !== "darwin", "only macOS protects folders");
  await startOver({ start: "folders-unasked" });
  await call("setMarkdownGeneration", { enabled: true });
  await expect
    .poll(async () => {
      try {
        return await call("libraryConversation", {
          agent: streamingAgent,
          sessionId: codexSessions.streaming,
        });
      } catch {
        return null;
      }
    })
    .not.toBeNull();
  await page.goto("/");
  await page
    .getByRole("navigation", { name: "页面" })
    .getByRole("button", { name: /^待确认归属（\d+）$/ })
    .click();
  await page.getByRole("button", { name: /^把 Codex 适配器改成流式读取/ }).click();
  const entry = page.getByRole("button", { name: "阅读会话库", exact: true });
  for (const width of [1280, 600]) {
    await page.setViewportSize({ width, height: 800 });
    await expect(entry).toHaveCount(1);
    await entry.click();
    await expect(page.locator(".library-prose .library-author").first()).toBeVisible();
    if (width === 600) await page.getByRole("button", { name: "切换文件列表", exact: true }).click();
    await expect(page.locator(".library-tree button[aria-expanded]")).toHaveCount(1);
    await expect(page.locator(".library-leaf[aria-current]")).toBeVisible();
    await page.getByRole("button", { name: "← 返回 待确认归属" }).click();
    await expect(entry).toBeFocused();
  }
});
