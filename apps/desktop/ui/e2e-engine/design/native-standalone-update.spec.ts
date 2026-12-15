import type { Api } from "../../src/api";
import { cliUpdateStandIn, standaloneUpdateCommand } from "./cli-update-native";
import { openStreamingConversation } from "./sample";
import { expect, test } from "./test";

const selected = { method: "native" as const, command: standaloneUpdateCommand };

test("standalone update checks the CLI and restores the same conversation and draft without a prompt", async ({
  page,
}) => {
  const native = await cliUpdateStandIn(page, "reconnect", selected);
  let prompts = 0;
  page.on("request", (request) => {
    if (request.url().endsWith("/api/chatPrompt")) prompts++;
  });
  await page.goto("/");
  await openStreamingConversation(page);
  await page.getByRole("button", { name: "接着做", exact: true }).click();
  const input = page.getByRole("textbox", { name: "给 Agent 的消息" });
  await expect(input).toBeEnabled();
  await input.fill("Keep this standalone update draft");
  await page.getByRole("button", { name: "换个 Agent 接着做或复制上下文" }).click();
  await page.getByRole("menuitem", { name: "关闭连接" }).click();
  const resume = page.getByRole("button", { name: "接着做", exact: true });
  await expect(resume).toBeEnabled();
  native.downgradedExternally();
  await resume.click();
  await expect(page.getByText(/将使用 Codex 自带的更新器/)).toBeVisible();
  const history = page.getByRole("group", { name: "对话记录" }).getByRole("article").first();
  await expect(history).toBeVisible();
  await page.getByRole("button", { name: "更新并继续" }).click();
  await expect(input).toBeEnabled();
  await expect(input).toHaveValue("Keep this standalone update draft");
  await expect(input).toBeFocused();
  expect(native.updates()).toBe(1);
  expect(prompts).toBe(0);
});

test("standalone failure offers only its copyable self-update command inside the app", async ({ page }) => {
  const native = await cliUpdateStandIn(page, "failed", selected);
  await page.addInitScript(() => {
    (globalThis as unknown as { catchNativeStandIn: Partial<Api> }).catchNativeStandIn = {
      copyText: async (text) => {
        sessionStorage.setItem("standalone-update-command", text);
      },
    };
  });
  await page.goto("/");
  await openStreamingConversation(page);
  await page.getByRole("button", { name: "更新并继续" }).click();
  await expect(page.getByRole("alert")).toContainText("更新未完成");
  await expect(page.locator(".cli-update-command")).toHaveCount(0);
  await page.getByRole("button", { name: "手动更新", exact: true }).click();
  await expect(page.locator(".cli-update-command")).toHaveCount(1);
  await expect(page.getByText(standaloneUpdateCommand, { exact: true })).toBeVisible();
  await expect(page.getByText("EACCES: permission denied", { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "复制原生安装更新命令" }).click();
  await expect
    .poll(() => page.evaluate(() => sessionStorage.getItem("standalone-update-command")))
    .toBe(standaloneUpdateCommand);
  await expect(page.getByRole("group", { name: "对话记录" }).getByRole("article").first()).toBeVisible();
  expect(native.updates()).toBe(1);
});

test("the Codex menu checks again after success without opening a chat or reinstalling", async ({ page }) => {
  const native = await cliUpdateStandIn(page, "automatic", selected);
  let opens = 0;
  page.on("request", (request) => {
    if (request.url().endsWith("/api/chatOpen")) opens++;
  });
  await page.goto("/");
  await openStreamingConversation(page);
  const check = async () => {
    await page.getByRole("button", { name: "换个 Agent 接着做或复制上下文" }).click();
    await page.getByRole("menuitem", { name: "检查 Codex CLI 更新" }).click();
  };
  await check();
  await expect(page.getByText("0.174.0 → 0.177.3")).toBeVisible();
  await expect(page.getByRole("button", { name: "更新并继续" })).toHaveCount(0);
  expect(native.updates()).toBe(0);
  await page.getByRole("button", { name: "更新 Codex CLI", exact: true }).click();
  await expect(page.getByText("Codex CLI 已更新至 0.177.3")).toBeVisible();
  await page.locator(".cli-release-result").getByRole("button").click();
  await check();
  await expect(page.getByText("Codex CLI 已是最新版本")).toBeVisible();
  await expect(page.getByText("当前版本 0.177.3")).toBeVisible();
  await expect(page.getByRole("button", { name: "更新 Codex CLI", exact: true })).toHaveCount(0);
  expect(native.updates()).toBe(1);
  expect(opens).toBe(0);
});
