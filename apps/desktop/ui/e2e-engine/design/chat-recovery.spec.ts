// Continuing the streaming conversation when it cannot reopen where it was, on the real engine:
// its working directory is gone, only Catch's archive of it is left, or another Codex app holds it.
import type { Page } from "@playwright/test";

import { pickDirectoryStandIn } from "./native-stand-in";
import { codexFiles, movedWorktree, openStreamingConversation } from "./sample";
import { controlAgent, expect, homeDir, setFaults, test } from "./test";

const running = (page: Page) => page.getByRole("status").filter({ hasText: /^进行中$/ });

test("recover a moved worktree without losing the original context", async ({ page }) => {
  // The folder picker is native; it answers the sample's other project.
  const picked = `${await homeDir()}/catch`;
  await pickDirectoryStandIn(page, picked);
  await setFaults(movedWorktree);
  await page.goto("/");
  await openStreamingConversation(page);
  await page.getByRole("button", { name: "接着做", exact: true }).click();
  const recovery = page.getByRole("heading", { name: "找不到原来的工作目录" });
  const choose = page.getByRole("button", { name: "选择工作目录" });
  await expect(recovery).toBeVisible();
  await choose.click();
  await expect(page.getByLabel("目标 Agent")).toHaveValue("codex");
  const context = page.getByLabel("编辑上下文");
  await expect(context).toHaveValue(/把 Codex 适配器改成流式读取/);
  await page.getByRole("button", { name: "脱敏并预览" }).click();
  await expect(page.getByRole("heading", { name: "确认最终发送内容" })).toBeVisible();
  await expect(page.getByText(picked, { exact: true })).toBeVisible();
  await expect(page.getByText(/> 把 Codex 适配器改成流式读取/)).toBeVisible();
  await expect(recovery).toHaveCount(0);
  await page.getByRole("button", { name: "取消", exact: true }).click();
  await expect(recovery).toBeVisible();
  await choose.click();
  await expect(context).toHaveValue(/把 Codex 适配器改成流式读取/);
  await page.getByRole("button", { name: "脱敏并预览" }).click();
  await expect(page.getByText(picked, { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "发送并开始" }).click();
  await expect(running(page)).toBeVisible();
});

test("review archived history before starting a new conversation in Catch", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "全部项目", exact: true }).click();
  // The agent's file is refused once synced: Catch shows the history it archived.
  await setFaults({ unreadable: [codexFiles.streaming] });
  await page.getByRole("button", { name: /^把 Codex 适配器改成流式读取/ }).click();
  await page.getByRole("button", { name: "接着做", exact: true }).click();
  await expect(page.getByRole("alert").getByText(/原始对话记录已不在这台电脑上/)).toBeVisible();
  await page.getByRole("button", { name: "用这段上下文新开对话" }).click();
  await expect(page.getByLabel("编辑上下文")).toHaveValue(/把 Codex 适配器改成流式读取/);
  await page.getByRole("button", { name: "脱敏并预览" }).click();
  await expect(page.getByRole("heading", { name: "确认最终发送内容" })).toBeVisible();
  await expect(running(page)).toHaveCount(0);
  await page.getByRole("button", { name: "发送并开始" }).click();
  await expect(running(page)).toBeVisible();
});

test("an occupied Codex conversation stays readable while reconnecting", async ({ page }) => {
  await controlAgent({ open: "occupied" });
  await page.goto("/");
  await openStreamingConversation(page);
  const original = page.locator(".transcript").getByText(/超过 50MB 的会话文件/);
  await expect(original).toBeVisible();
  await page.getByRole("button", { name: "接着做", exact: true }).click();

  const heading = page.getByRole("heading", { name: "这条对话已在别处打开" });
  const rawError = page.getByText(/thread_active_writer/);
  await expect(heading).toBeVisible();
  await expect(page.getByText(/关闭对话，再点「重新连接」/)).toBeVisible();
  await expect(page.getByRole("button", { name: "带上下文新开对话" })).toBeVisible();
  await expect(original).toBeVisible();
  await expect(page.getByRole("region", { name: /^要处理（/ })).toHaveCount(0);
  await expect(rawError).toHaveCount(0);
  const details = page.getByRole("button", { name: "详情", exact: true });
  await expect(details).toHaveAttribute("aria-expanded", "false");
  await details.press("Enter");
  await expect(details).toHaveAttribute("aria-expanded", "true");
  await expect(rawError).toBeVisible();

  await page.getByRole("button", { name: "重新连接", exact: true }).click();
  await expect(heading).toBeVisible();
  await expect(rawError).toBeHidden();
  await expect(original).toBeVisible();
  await page.getByRole("button", { name: "关闭提示", exact: true }).click();
  await expect(heading).toHaveCount(0);
  await expect(original).toBeVisible();
});
