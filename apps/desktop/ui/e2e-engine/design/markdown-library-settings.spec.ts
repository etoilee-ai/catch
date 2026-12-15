import { appendFile, rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { codexFiles } from "./sample";
import { call, control, expect, homeDir, startOver, test } from "./test";

test("returns keyboard focus to the switch after a generation retry succeeds", async ({ page }) => {
  await startOver({ start: "markdown-library" });
  await page.goto("/");
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await page.getByRole("button", { name: "会话复用", exact: true }).click();
  const region = page.getByRole("region", { name: "Markdown 会话库" });
  await expect(region.getByText("已同步", { exact: true })).toBeVisible();
  const root = (await call("markdownLibrary")) as string;
  const backup = root + "-unavailable";
  await rename(root, backup);
  try {
    // Block the isolated generated directory, then let a real source change make generation fail.
    await writeFile(root, "blocked");
    await appendFile(
      join(await homeDir(), codexFiles.nginx),
      JSON.stringify({
        type: "event_msg",
        timestamp: "2026-11-18T10:00:00Z",
        payload: { type: "user_message", message: "Refresh the Markdown library for the retry focus check." },
      }) + "\n",
    );
    await expect(region.getByText("无法生成会话文件，请检查磁盘空间和目录权限")).toBeVisible({
      timeout: 45000,
    });
  } finally {
    await unlink(root);
    await rename(backup, root);
  }
  const retry = region.getByRole("button", { name: "重试生成" });
  await retry.focus();
  await retry.press("Enter");
  await expect(retry).toHaveCount(0);
  await expect(region.getByRole("switch", { name: "自动更新" })).toBeFocused();
  await expect(region.getByText("已同步", { exact: true })).toBeVisible();
});

test("keeps the automatic-update switch usable through a held write, failure and retry", async ({ page }) => {
  await startOver({ start: "markdown-library" });
  await page.goto("/");
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await page.getByRole("button", { name: "会话复用", exact: true }).click();
  const region = page.getByRole("region", { name: "Markdown 会话库" });
  const toggle = region.getByRole("switch", { name: "自动更新" });
  await expect(region.getByText("已同步", { exact: true })).toBeVisible();
  await expect(toggle).toBeChecked();
  await control({ method: "setMarkdownGeneration", hold: true });
  await toggle.focus();
  await toggle.press("Space");
  await expect(toggle).toHaveAttribute("aria-busy", "true");
  await expect(toggle.locator(".spinner")).toBeVisible();
  await expect(toggle).toBeChecked();
  await toggle.press("Space");
  await expect(toggle).toBeFocused();
  await expect(region.getByRole("button", { name: "阅读会话库" })).toBeEnabled();
  await control({
    method: "setMarkdownGeneration",
    error: { kind: "failed", message: "Permission denied (os error 13)", retryable: true },
  });
  await expect(region.getByRole("alert")).toContainText("无法更改自动更新设置");
  await expect(toggle).not.toHaveAttribute("aria-busy", "true");
  await expect(toggle).toBeChecked();
  await expect(toggle).toBeFocused();
  await expect(region.getByRole("button", { name: "详情" })).toHaveAttribute("aria-expanded", "false");
  await control({ method: "setMarkdownGeneration" });
  await toggle.press("Space");
  await expect(toggle).not.toBeChecked();
  await expect(region.getByText("已暂停，已有文件仍可阅读")).toBeVisible();
  await toggle.press("Enter");
  await expect(toggle).toBeChecked();
  await expect(region.getByText("已同步", { exact: true })).toBeVisible();
  const menu = region.getByRole("button", { name: "会话库位置操作" });
  await menu.press("Enter");
  await expect(page.getByRole("menuitem", { name: "更改位置…" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(menu).toBeFocused();
  await page.setViewportSize({ width: 780, height: 800 });
  await menu.scrollIntoViewIfNeeded();
  await expect(menu).toBeInViewport();
  await expect(region.getByRole("switch")).toBeInViewport();
  await expect.poll(() => page.evaluate("document.documentElement.scrollWidth <= innerWidth")).toBe(true);
});
