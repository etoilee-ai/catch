import type { Api, CliUpdateMethod } from "../../src/api";
import {
  claudeCommands,
  claudeUpdateStandIn,
  openClaudeConversation,
  requestClaudeUpdate,
} from "./claude-update-native";
import { expect, test } from "./test";

test("Claude update preserves a closed conversation's draft and waits for explicit resume", async ({
  page,
}) => {
  const native = await claudeUpdateStandIn(page, "native", "pending");
  let prompts = 0;
  page.on("request", (request) => {
    if (request.url().endsWith("/api/chatPrompt")) prompts++;
  });
  await page.goto("/");
  await openClaudeConversation(page);
  await page.getByRole("button", { name: "接着做", exact: true }).click();
  const input = page.getByRole("textbox", { name: "给 Agent 的消息" });
  await expect(input).toBeEnabled();
  await input.fill("Keep this unsent Claude draft");
  await page.getByRole("button", { name: "换个 Agent 接着做或复制上下文" }).click();
  await expect(page.getByRole("menuitem", { name: "检查 Claude Code CLI 更新" })).toHaveCount(0);
  await page.getByRole("menuitem", { name: "关闭连接" }).click();
  await expect(page.getByRole("button", { name: "接着做", exact: true })).toBeEnabled();
  await requestClaudeUpdate(page);
  const update = page.getByRole("button", { name: "更新 Claude Code CLI" });
  await update.click();
  await expect(update).toHaveAttribute("aria-busy", "true");
  await update.evaluate((button) => (button as unknown as { click(): void }).click());
  await expect(page.getByRole("group", { name: "对话记录" }).getByRole("article").first()).toBeVisible();
  expect(native.updates()).toBe(1);
  native.finish();
  await expect(page.getByText("Claude Code CLI 已更新至 2.1.332")).toBeVisible();
  await expect(input).toHaveCount(0);
  await page.locator(".cli-release-result").getByRole("button").click();
  await requestClaudeUpdate(page);
  await expect(page.getByText("Claude Code CLI 已是最新版本")).toBeVisible();
  await expect(page.getByRole("button", { name: "更新 Claude Code CLI" })).toHaveCount(0);
  expect(native.updates()).toBe(1);
  await page.locator(".cli-release-result").getByRole("button").click();
  await page.getByRole("button", { name: "接着做", exact: true }).click();
  await expect(input).toBeEnabled();
  await expect(input).toHaveValue("Keep this unsent Claude draft");
  await expect(input).toBeFocused();
  await expect(page.getByRole("heading", { name: "检查 Claude Code CLI 更新" })).toHaveCount(0);
  expect(prompts).toBe(0);
});

test("Claude update failures keep a copyable command and collapsed diagnostics", async ({ page }) => {
  await claudeUpdateStandIn(page, "native", "failed");
  await page.addInitScript(() => {
    (globalThis as unknown as { catchNativeStandIn: Partial<Api> }).catchNativeStandIn = {
      copyText: async (text) => {
        sessionStorage.setItem("claude-update-command", text);
      },
    };
  });
  await page.goto("/");
  await openClaudeConversation(page);
  await requestClaudeUpdate(page);
  await page.getByRole("button", { name: "更新 Claude Code CLI" }).click();
  await expect(page.getByRole("alert")).toContainText("更新未完成");
  await expect(page.getByText(claudeCommands.native, { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "手动更新", exact: true }).click();
  await expect(page.getByText(claudeCommands.native, { exact: true })).toBeVisible();
  await expect(page.getByText("EACCES: permission denied", { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "复制原生安装更新命令" }).click();
  await expect
    .poll(() => page.evaluate(() => sessionStorage.getItem("claude-update-command")))
    .toBe(claudeCommands.native);
});

for (const [method, label] of [
  ["npm", "通过 npm 安装"],
  ["homebrew", "通过 Homebrew 安装"],
  ["winget", "通过 WinGet 安装"],
] as const) {
  test(`Claude ${method} updates show the selected installation's command`, async ({ page }) => {
    await claudeUpdateStandIn(page, method as CliUpdateMethod, "failed");
    await page.goto("/");
    await openClaudeConversation(page);
    await requestClaudeUpdate(page);
    await page.getByRole("button", { name: "更新 Claude Code CLI" }).click();
    await page.getByRole("button", { name: "手动更新", exact: true }).click();
    await expect(page.getByText(label, { exact: true })).toBeVisible();
    await expect(page.getByText(claudeCommands[method], { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "取消", exact: true }).click();
    await expect(page.getByRole("button", { name: "接着做", exact: true })).toBeEnabled();
  });
}

test("system-wide Claude installations offer manual recovery without starting an updater", async ({
  page,
}) => {
  const native = await claudeUpdateStandIn(page, "winget", "manual");
  await page.goto("/");
  await openClaudeConversation(page);
  await requestClaudeUpdate(page);
  await expect(page.getByText(/这是系统级安装/)).toBeVisible();
  await expect(page.getByText(claudeCommands.winget, { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "查看手动更新步骤" }).click();
  await expect(page.getByText(claudeCommands.winget, { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "更新 Claude Code CLI" })).toHaveCount(0);
  expect(native.updates()).toBe(0);
});
