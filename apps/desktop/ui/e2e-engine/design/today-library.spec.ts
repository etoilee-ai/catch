import { expectVerticallyAligned } from "../support/alignment";
import { diagnosticsCopyStandIn } from "./diagnostics-copy-native";
import { codexSessions, streamingAgent } from "./sample";
import { call, control, designNow, expect, startOver, test } from "./test";

const since = new Date("2026-11-17T00:00:00+08:00").getTime();

test("keeps the reading entry level with today's headline in wide and narrow windows", async ({ page }) => {
  await startOver({ start: "markdown-library" });
  await page.goto("/");
  const entry = page.getByRole("button", { name: "阅读今天的对话", exact: true });
  for (const width of [1280, 720]) {
    await page.setViewportSize({ width, height: 800 });
    await expectVerticallyAligned(page.locator(".home-title"), entry);
  }
});

test("centers the library title and aligns the file list toggle before choosing a file", async ({ page }) => {
  await startOver({ start: "markdown-library" });
  await page.goto("/");
  await page.getByRole("button", { name: "阅读今天的对话", exact: true }).click();
  const toggle = page.getByRole("button", { name: "切换文件列表" });
  const filter = page.getByPlaceholder("筛选标题或文件名");
  for (const width of [720, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    await expectVerticallyAligned(filter, toggle);
    await expect
      .poll(async () => {
        const title = await page.locator(".library-reader > header > strong").boundingBox();
        return title ? Math.abs(title.x + title.width / 2 - width / 2) : Infinity;
      })
      .toBeLessThanOrEqual(1);
    if (width === 720) await page.getByRole("button", { name: "查看全部会话" }).click();
  }
});

test("reads today's activity regardless of the chart range and can browse the complete library", async ({
  page,
}) => {
  await startOver({ start: "markdown-library" });
  await page.goto("/");
  await page.getByRole("radio", { name: "近 12 个月", exact: true }).click();
  const entry = page.getByRole("button", { name: "阅读今天的对话", exact: true });
  await expect(page.getByRole("button", { name: "复制今天的对话清单", exact: true })).toHaveCount(0);
  const [, old] = (await call("libraryConversation", {
    agent: streamingAgent,
    sessionId: codexSessions.nginx,
  })) as [string, string];
  const [, current] = (await call("libraryConversation", {
    agent: streamingAgent,
    sessionId: codexSessions.streaming,
  })) as [string, string];
  await entry.click();
  const currentFile = current.split("/").at(-1)!;
  const oldFile = old.split("/").at(-1)!;
  await expect(page.getByRole("button", { name: currentFile, exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: oldFile, exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: currentFile, exact: true }).click();
  await expect(page.locator(".library-author").first()).toBeVisible();
  await page.getByRole("button", { name: "查看全部会话", exact: true }).click();
  const folder = page.getByTitle(old.split("/")[0]!, { exact: true });
  if ((await folder.getAttribute("aria-expanded")) === "false") await folder.click();
  await page.getByRole("button", { name: oldFile, exact: true }).click();
  await expect(page.locator(".library-leaf[aria-current]")).toHaveAttribute("aria-label", oldFile);
  await page.getByRole("button", { name: "文件操作", exact: true }).click();
  await expect(page.getByRole("menuitem", { name: "在文件夹中显示" })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "复制今天的对话清单" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "只看今天", exact: true }).click();
  await expect(page.locator(".library-leaf[aria-current]")).toHaveAttribute("aria-label", currentFile);
  await expect(page.getByRole("button", { name: oldFile, exact: true })).toHaveCount(0);
  const names = await Promise.all(
    (await page.locator(".library-leaf").all()).map((button) => button.getAttribute("aria-label")),
  );
  const differentName = names.find((name) => name !== null && name !== currentFile)!;
  expect(differentName).toBeTruthy();
  await page.getByRole("button", { name: differentName, exact: true }).click();
  await page.getByRole("button", { name: "查看全部会话", exact: true }).click();
  await expect(page.locator(".library-leaf[aria-current]")).toHaveAttribute("aria-label", oldFile);
  await page.getByRole("button", { name: "只看今天", exact: true }).click();
  await expect(page.locator(".library-leaf[aria-current]")).toHaveAttribute("aria-label", differentName!);
  await page.getByRole("button", { name: "← 返回首页" }).click();
  await expect(entry).toBeFocused();
});

test("copies the whole daily list from the reader menu independently of the selected file", async ({
  page,
}) => {
  await startOver({ start: "markdown-library" });
  await diagnosticsCopyStandIn(page);
  await page.goto("/");
  await page.getByRole("button", { name: "阅读今天的对话", exact: true }).click();
  const expected = (await call("todayConversations", { since, language: "zh" })) as { markdown: string };
  const rows = page.locator(".library-leaf");
  await expect.poll(() => rows.count()).toBeGreaterThan(1);
  for (const row of [rows.first(), rows.last()]) {
    await row.click();
    await expect(page.locator(".library-reader > header .more-menu-trigger")).toHaveCount(1);
    await page.getByRole("button", { name: "今日会话操作", exact: true }).click();
    await expect(page.getByRole("menuitem").first()).toHaveText("在文件夹中显示");
    await expect(page.getByRole("menuitem").last()).toHaveText("复制今天的对话清单");
    await page.getByRole("menuitem", { name: "复制今天的对话清单", exact: true }).click();
    await expect(page.locator(".copy-context-feedback")).toHaveAttribute("role", "status");
    await expect
      .poll(() => page.evaluate(() => sessionStorage.getItem("diagnostic-copied-text")))
      .toBe(expected.markdown);
    await page.getByRole("button", { name: "关闭复制提示" }).click();
  }
});

test("keeps just the daily action on the narrow list and adds the visible file's controls once", async ({
  page,
}) => {
  await startOver({ start: "markdown-library" });
  await page.goto("/");
  await page.getByRole("button", { name: "阅读今天的对话", exact: true }).click();
  await page.setViewportSize({ width: 389, height: 680 });
  const trigger = page.getByRole("button", { name: "今日会话操作" });
  for (const selected of [false, true]) {
    if (selected) {
      await page.locator(".library-leaf").first().click();
      await expect(page.locator(".library-author").first()).toBeVisible();
      await trigger.click();
      await page.getByRole("menuitemcheckbox", { name: "完整阅读" }).click();
      await expect(page.getByRole("menuitemcheckbox", { name: "完整阅读" })).toBeChecked();
      await expect(page.getByRole("menuitem", { name: "复制今天的对话清单" })).toBeInViewport();
      await page.keyboard.press("Escape");
      await page.getByRole("button", { name: "切换文件列表" }).click();
    }
    await trigger.click();
    await expect(page.getByRole("menuitem")).toHaveText(["复制今天的对话清单"]);
    await expect(page.getByRole("menuitemcheckbox")).toHaveCount(0);
    await expect(page.getByRole("separator")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(trigger).toBeFocused();
  }
});

test("hides the home entry on a quiet day while keeping the complete library available elsewhere", async ({
  page,
}) => {
  await startOver({ start: "markdown-library" });
  await expect.poll(() => call("markdownLibrary")).not.toBeNull();
  await page.clock.setFixedTime(new Date(designNow.getTime() + 86_400_000));
  await page.goto("/");
  await expect(page.getByText("今天还没有对话", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "阅读今天的对话", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "全部项目", exact: true }).click();
  await page.getByRole("button", { name: "阅读会话库", exact: true }).click();
  await expect.poll(() => page.locator(".library-folder").count()).toBeGreaterThan(0);
});

test("shows today's loading and recoverable failure states without exposing historical files", async ({
  page,
}) => {
  await startOver({ start: "markdown-library" });
  await control({ method: "libraryToday", hold: true });
  await page.goto("/");
  await page.getByRole("button", { name: "阅读今天的对话", exact: true }).click();
  await expect(page.getByRole("list", { name: "正在读取文件列表" })).toBeVisible();
  await expect(page.locator(".library-leaf")).toHaveCount(0);
  await control({
    method: "libraryToday",
    error: { kind: "store", reason: { code: "busy" }, retryable: true },
  });
  await expect(page.getByRole("button", { name: "重试", exact: true })).toBeVisible();
  await control({ method: "libraryToday" });
  await page.getByRole("button", { name: "重试", exact: true }).click();
  await expect.poll(() => page.locator(".library-leaf").count()).toBeGreaterThan(0);
});
