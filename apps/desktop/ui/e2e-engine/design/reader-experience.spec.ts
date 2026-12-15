import type { Page } from "@playwright/test";
import { appendFile } from "node:fs/promises";
import { join } from "node:path";
import { call, control, expect, startOver, test } from "./test";
import { codexSessions, openStreamingConversation } from "./sample";

async function openReader(page: Page) {
  await page.goto("/");
  await page
    .getByRole("navigation", { name: "页面" })
    .getByRole("button", { name: "research", exact: true })
    .click();
  await page.getByRole("button", { name: "阅读会话库" }).click();
}

test("keeps a document readable across filtering and failed refresh, with a working retry", async ({
  page,
}) => {
  await startOver({ start: "markdown-library" });
  await openReader(page);
  await page.locator(".library-leaf").first().click();
  const document = page.locator(".library-prose");
  await expect(document.locator(".library-author")).toHaveCount(4);
  const input = page.getByRole("textbox", { name: "筛选标题或文件名" });
  await input.fill("133");
  await expect(page.locator(".library-no-matches")).toBeVisible();
  await expect(document.locator(".library-author")).toHaveCount(4);
  await page.locator(".library-no-matches").getByRole("button", { name: "清除筛选" }).click();
  await expect(input).toBeFocused();
  await input.fill("133");
  await input.press("Escape");
  await expect(input).toHaveValue("");
  await expect(page.locator(".library-leaf").first()).toBeVisible();
  await control({
    method: "libraryBody",
    error: { kind: "failed", message: "Permission denied (os error 13)", retryable: true },
  });
  await expect(page.getByRole("button", { name: "刷新", exact: true })).toHaveCount(0);
  const notice = page.locator(".library-update-failure");
  await expect(notice).toBeVisible();
  await expect(document.locator(".library-author")).toHaveCount(4);
  await expect(notice.getByRole("button", { name: "详情" })).toHaveAttribute("aria-expanded", "false");
  await control({ method: "libraryBody" });
  await notice.getByRole("button", { name: "重试", exact: true }).click();
  await expect(notice).toHaveCount(0);
});

test("offers new content inside the document pane and follows it only when requested", async ({ page }) => {
  await startOver({ start: "markdown-library" });
  await page.goto("/");
  await openStreamingConversation(page);
  await page.getByRole("button", { name: "阅读会话库" }).click();
  await page.setViewportSize({ width: 1280, height: 450 });
  const prose = page.locator(".library-prose");
  await expect(prose.locator(".library-author").first()).toBeVisible();
  // Start above the end on both engines, even when the whole first screen is compact.
  await expect
    .poll(() =>
      prose.evaluate((element) => {
        const pane = element as unknown as { scrollHeight: number; clientHeight: number };
        return pane.scrollHeight - pane.clientHeight;
      }),
    )
    .toBeGreaterThan(2);
  await prose.evaluate((element) => {
    const viewport = element as unknown as { scrollTop: number; dispatchEvent: (event: Event) => void };
    viewport.scrollTop = 0;
    viewport.dispatchEvent(new Event("scroll"));
  });
  const root = (await call("markdownLibrary")) as string;
  const [, path] = (await call("libraryConversation", {
    agent: "codex",
    sessionId: codexSessions.streaming,
  })) as [string, string];
  await appendFile(join(root, path), "\n\nExternal annotation for the reader.\n");
  const more = page.getByRole("button", { name: "查看新增内容", exact: true });
  await expect(more).toBeVisible();
  expect((await more.boundingBox())!.width).toBeLessThan(
    (await page.locator(".library-document-pane").boundingBox())!.width / 2,
  );
  await expect
    .poll(() => prose.evaluate((element) => (element as unknown as { scrollTop: number }).scrollTop))
    .toBe(0);
  await more.click();
  await expect(more).toHaveCount(0);
  await expect
    .poll(() =>
      prose.evaluate((element) => {
        const viewport = element as unknown as {
          scrollHeight: number;
          clientHeight: number;
          scrollTop: number;
        };
        return viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop;
      }),
    )
    .toBeLessThanOrEqual(2);
});

test("shows list skeletons before the first answer and keeps the filter in place while scrolling", async ({
  page,
}) => {
  await startOver({ start: "markdown-library" });
  await control({ method: "libraryFolders", hold: true });
  await openReader(page);
  await expect(page.getByRole("list", { name: "正在读取文件列表" })).toBeVisible();
  await expect(page.getByText("选择文件开始阅读", { exact: true })).toHaveCount(0);
  await control({ method: "libraryFolders" });
  await expect(page.locator(".library-leaf")).toHaveCount(2);
  const lastRow = (await page.locator(".library-leaf").last().boundingBox())!;
  // macOS reserves a titlebar, so derive the clipped viewport from the rendered rows.
  await page.setViewportSize({ width: 1280, height: Math.ceil(lastRow.y + lastRow.height / 2) });
  await expect
    .poll(() =>
      page.locator(".library-tree").evaluate((element) => {
        const tree = element as unknown as { scrollHeight: number; clientHeight: number };
        return tree.scrollHeight > tree.clientHeight;
      }),
    )
    .toBe(true);
  const input = page.getByRole("textbox", { name: "筛选标题或文件名" });
  const top = (await input.boundingBox())!.y;
  await page.locator(".library-tree").evaluate((element) => {
    const tree = element as unknown as { scrollTop: number; scrollHeight: number };
    tree.scrollTop = tree.scrollHeight;
  });
  await expect(input).toBeInViewport();
  await expect.poll(async () => (await input.boundingBox())!.y).toBe(top);
  await page.setViewportSize({ width: 600, height: 800 });
  await input.fill("133");
  await expect(page.locator(".library-no-matches")).toBeVisible();
  await input.press("Escape");
  await page.locator(".library-leaf").last().click();
  await expect(page.getByRole("region", { name: "会话正文" })).toBeVisible();
  await page.getByRole("button", { name: "切换文件列表" }).click();
  await expect(input).toBeVisible();
});
