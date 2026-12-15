import type { LibraryFolders } from "../../src/api";
import { appendFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, startOver, test, call } from "./test";
import type { Page } from "@playwright/test";
import { openPage } from "../../scripts/screen-navigation";
import { focusWithKeyboard } from "../keyboard-focus";

async function openLibrary(page: Page) {
  await openPage("research")(page);
  await page.getByRole("button", { name: "阅读会话库" }).click();
  await page.locator(".library-leaf").filter({ hasText: "save_note" }).click();
  await expect(page.locator(".library-author time").first()).toBeVisible();
}

test("reads clean Markdown with lightweight controls and no metadata outline", async ({ page }) => {
  await startOver({ start: "markdown-library" });
  await page.goto("/");
  await openLibrary(page);
  const leaf = page.locator(".library-leaf[aria-current]");
  const name = await leaf.getAttribute("aria-label");
  const folders = (await call("libraryFolders", { project: null })) as LibraryFolders;
  const folder = folders.folders.find((entry) => entry.path.startsWith("research - "))!.path;
  const relative = `${folder}/${name}`;
  const body = (await call("libraryBody", { relative })) as string;
  expect(body).toContain("<!-- catch:conversation:2 -->");
  expect(body).not.toContain("Recorded tool calls");
  expect(body).not.toContain("Recorded tool results");
  expect(body).not.toContain("Files written");
  const prose = page.locator(".library-prose");
  await expect(prose.locator(".message-day").filter({ hasText: "11 月 15 日" }).first()).toBeVisible();
  const time = prose.locator(".library-author time").first();
  await focusWithKeyboard(time);
  await expect(page.getByRole("tooltip")).toHaveText(/2026 年 11 月 15 日 .* UTC\+08:00/);
  await time.press("Escape");
  await expect(page.getByRole("tooltip")).toHaveCount(0);
  await expect(page.getByRole("navigation", { name: "本页目录" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "对话", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "执行记录", exact: true })).toHaveCount(0);
  const toggle = page.getByRole("button", { name: "切换文件列表", exact: true });
  await expect(page.getByRole("button", { name: "刷新", exact: true })).toHaveCount(0);
  await expect(page.locator(".library-leaf").first()).toHaveCSS("height", "48px");
  await expect(page.locator(".library-tree button[aria-expanded]").first()).toHaveCSS("height", "26px");
  await expect(leaf.locator(".library-row-label")).toHaveCSS("-webkit-line-clamp", "2");
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await toggle.click();
  await expect(page.locator(".library-files")).toHaveAttribute("inert", "");
  await expect(page.locator(".library-files")).toHaveCSS("transition-duration", "0.18s, 0s");
  await expect(page.locator(".library-files")).toBeHidden();
  await expect(page.getByRole("textbox", { name: "筛选标题或文件名" })).toHaveCount(0);
  await focusWithKeyboard(toggle);
  await toggle.click();
  await expect(page.getByRole("textbox", { name: "筛选标题或文件名" })).toBeVisible();
  await expect(prose.locator(".library-author")).toHaveCount(4);
  expect(await call("libraryBody", { relative })).toBe(body);
  await page.setViewportSize({ width: 600, height: 800 });
  await expect(time).toHaveText(/^\d{2}:\d{2}$/);
  await toggle.click();
  const filter = page.getByRole("textbox", { name: "筛选标题或文件名" });
  await expect(filter).toBeFocused();
  await expect(page.locator(".library-reading-pane")).toHaveAttribute("inert", "");
  await page.locator(".library-leaf[aria-current]").click();
  await expect(toggle).toBeFocused();
  await expect(page.locator(".library-files")).toBeHidden();
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(page.locator(".library-files")).toHaveCSS("transition-duration", "0s");
  await page.setViewportSize({ width: 1280, height: 800 });
  await toggle.click();
  await expect(page.locator(".library-files")).toBeHidden();
  await page.setViewportSize({ width: 600, height: 800 });
  await toggle.click();
  await expect(filter).toBeFocused();
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(page.locator(".library-files")).toBeHidden();
  await expect(toggle).toBeFocused();
  await expect
    .poll(() =>
      page.locator("html").evaluate((element) => {
        const root = element as unknown as { scrollWidth: number; clientWidth: number };
        return root.scrollWidth <= root.clientWidth;
      }),
    )
    .toBe(true);
});

test("navigates turns and authored sections, including external annotations", async ({ page }) => {
  await startOver({ start: "markdown-library" });
  await page.goto("/");
  await openLibrary(page);
  const name = await page.locator(".library-leaf[aria-current]").getAttribute("aria-label");
  const folders = (await call("libraryFolders", { project: null })) as LibraryFolders;
  const folder = folders.folders.find((entry) => entry.path.startsWith("research - "))!.path;
  const root = (await call("markdownLibrary")) as string;
  await appendFile(
    join(root, folder, name!),
    "\n\n## Evidence\n\nRecorded evidence.\n\n## Next steps\n\nRead the recorded evidence.\n",
  );
  const outline = page.getByRole("navigation", { name: "会话目录" });
  await expect(outline.getByRole("button")).toHaveText([
    /^01save_note/u,
    /^02列出需要的测试用例/u,
    "Evidence",
    "Next steps",
  ]);
  await outline.getByRole("button", { name: "Next steps", exact: true }).click();
  await expect(outline.getByRole("button", { name: "Next steps", exact: true })).toHaveAttribute(
    "aria-current",
    "location",
  );
  await expect(page.getByRole("heading", { name: "Next steps", exact: true })).toBeVisible();
});
