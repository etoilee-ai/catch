// The first-run screen on the real engine: a store the user has not entered (`/reset?first-run`),
// a source the system refuses to read (`unreadable` fault) and settings that cannot be read.
import { readdir } from "node:fs/promises";
import { call, control, expect, startOver, test } from "./test";

test("open the most recent local conversation from the first screen", async ({ page }) => {
  await startOver({ faults: {}, start: "first-run" });
  await page.goto("/");
  await expect(page.getByRole("heading", { name: /^找到了你的/ })).toBeVisible();
  await page.getByRole("button", { name: /^最近对话/ }).click();
  await expect(page.getByRole("region", { name: "对话", exact: true })).toBeVisible();
});

test("recover a restricted source from the first screen", async ({ page }) => {
  await startOver({ faults: { unreadable: [".codex/sessions"] }, start: "first-run" });
  await page.goto("/");
  await expect(page.getByText(/^无读取权限/)).toBeVisible();
  await page.getByText("查看授权步骤", { exact: true }).click();
  await expect(page.getByText(/检查当前账户/)).toBeVisible();
  await page.getByRole("button", { name: "立即重新扫描" }).click();
  await expect(page.getByRole("list", { name: "找到的项目" })).toBeVisible();
});

test("continue into Catch after a startup settings error", async ({ page }) => {
  await control({
    method: "firstRunDone",
    error: { kind: "store", reason: { code: "busy" }, retryable: true },
  });
  await page.goto("/");
  await expect(page.getByRole("alert")).toContainText("读不到本机设置");
  await page.getByRole("button", { name: "继续进入 Catch" }).click();
  await expect(page.getByRole("navigation", { name: "页面" })).toBeVisible();
});

test("decline Markdown before the first export and keep one setting in reuse", async ({ page }) => {
  await startOver({ start: "first-run" });
  await page.goto("/");
  await expect(page.getByText("对话和 Markdown 副本保存在本机。")).toBeVisible();
  await expect(page.getByRole("switch")).toHaveCount(0);
  await page.getByRole("button", { name: "管理数据" }).click();
  const toggle = page.getByRole("switch", { name: "生成 Markdown 会话库" });
  await expect(toggle).toBeChecked();
  const root = (await call("markdownLibrary")) as string;
  expect(await readdir(root)).toEqual([]);
  await toggle.click();
  await expect(toggle).not.toBeChecked();
  await page.getByRole("button", { name: "进入 Catch" }).click();
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await page.getByRole("button", { name: "会话复用", exact: true }).click();
  await expect(page.getByRole("switch", { name: "自动更新" })).not.toBeChecked();
  expect(await readdir(root)).toEqual([]);
});
