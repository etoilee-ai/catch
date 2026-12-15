import type { Api } from "../../src/api";
import { cliUpdateStandIn, updateCommand } from "./cli-update-native";
import { openStreamingConversation } from "./sample";
import { expect, test } from "./test";

for (const theme of ["dark", "light"] as const) {
  test(`secondary recovery actions retain visible hover feedback in ${theme} mode`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: theme });
    await cliUpdateStandIn(page);
    await page.goto("/");
    await openStreamingConversation(page);
    await page.getByRole("button", { name: "手动更新", exact: true }).click();
    await page.mouse.move(0, 0);
    const check = page.getByRole("button", { name: "检查并继续", exact: true });
    const card = page.locator(".chat-recovery");
    const background = await card.evaluate((element) => {
      const browser = globalThis as unknown as {
        getComputedStyle(element: unknown): { backgroundColor: string };
      };
      return browser.getComputedStyle(element).backgroundColor;
    });
    await expect(check).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await check.hover();
    await expect(check).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await expect(check).not.toHaveCSS("background-color", background);
  });
}

test("one click updates, checks the real capability and resumes without sending a prompt", async ({
  page,
}) => {
  const native = await cliUpdateStandIn(page, "pending");
  let prompts = 0;
  page.on("request", (request) => {
    if (request.url().endsWith("/api/chatPrompt")) prompts++;
  });
  await page.goto("/");
  await openStreamingConversation(page);
  const history = page.getByRole("group", { name: "对话记录" });
  await expect(history.getByRole("article").first()).toBeVisible();
  const update = page.getByRole("button", { name: "更新并继续" });
  await update.click();
  await expect(update).toHaveAttribute("aria-busy", "true");
  await update.evaluate((button) => (button as unknown as { click(): void }).click());
  await expect(history.getByRole("article").first()).toBeVisible();
  expect(native.updates()).toBe(1);
  native.finish();
  const input = page.getByRole("textbox", { name: "给 Agent 的消息" });
  await expect(input).toBeEnabled();
  await expect(input).toBeFocused();
  await expect(page.getByRole("heading", { name: "需要更新 Codex CLI" })).toHaveCount(0);
  await expect(history.getByRole("article").first()).toBeVisible();
  expect(prompts).toBe(0);
});

test("a failed native update keeps a copyable command and collapsed diagnostics in the app", async ({
  page,
}) => {
  await cliUpdateStandIn(page, "failed");
  await page.addInitScript(() => {
    (globalThis as unknown as { catchNativeStandIn: Partial<Api> }).catchNativeStandIn = {
      copyText: async (text) => {
        sessionStorage.setItem("copied-cli-command", text);
      },
    };
  });
  await page.goto("/");
  await openStreamingConversation(page);
  await page.getByRole("button", { name: "更新并继续" }).click();
  await expect(page.getByRole("alert")).toContainText("更新未完成");
  await expect(page.getByText(updateCommand, { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "手动更新", exact: true }).click();
  await expect(page.getByText(updateCommand, { exact: true })).toBeVisible();
  await expect(page.getByText("EACCES: permission denied", { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "复制 Homebrew 更新命令" }).click();
  await expect
    .poll(() => page.evaluate(() => sessionStorage.getItem("copied-cli-command")))
    .toBe(updateCommand);
  const error = page.getByRole("alert");
  await error.getByRole("button", { name: "详情" }).click();
  await expect(page.getByText("EACCES: permission denied", { exact: true })).toBeVisible();
});

test("manual updates check and reconnect on window focus", async ({ page }) => {
  const native = await cliUpdateStandIn(page, "manual");
  await page.goto("/");
  await openStreamingConversation(page);
  await expect(page.getByRole("button", { name: "复制 Homebrew 更新命令" })).toHaveCount(0);
  await page.getByRole("button", { name: "查看手动更新步骤" }).click();
  await expect(page.getByRole("button", { name: "复制 Homebrew 更新命令" })).toBeVisible();
  await expect(page.getByRole("button", { name: "查看更新步骤" })).toHaveCount(0);
  native.updatedExternally();
  await page.evaluate(() =>
    (globalThis as unknown as { dispatchEvent(event: Event): void }).dispatchEvent(new Event("focus")),
  );
  await expect(page.getByRole("textbox", { name: "给 Agent 的消息" })).toBeEnabled();
  expect(native.updates()).toBe(0);
});

test("a CLI downgraded after connecting reaches update recovery and preserves the unsent draft", async ({
  page,
}) => {
  const native = await cliUpdateStandIn(page, "reconnect");
  let prompts = 0;
  page.on("request", (request) => {
    if (request.url().endsWith("/api/chatPrompt")) prompts++;
  });
  await page.goto("/");
  await openStreamingConversation(page);
  await page.getByRole("button", { name: "接着做", exact: true }).click();
  const input = page.getByRole("textbox", { name: "给 Agent 的消息" });
  await expect(input).toBeEnabled();
  await input.fill("Keep this unsent QA draft");
  await page.getByRole("button", { name: "换个 Agent 接着做或复制上下文" }).click();
  await page.getByRole("menuitem", { name: "关闭连接" }).click();
  const resume = page.getByRole("button", { name: "接着做", exact: true });
  await expect(resume).toBeEnabled();
  native.downgradedExternally();
  await resume.click();
  await expect(page.getByRole("heading", { name: "需要更新 Codex CLI" })).toHaveCount(1);
  await expect(page.getByRole("heading", { name: "打不开原来的对话" })).toHaveCount(0);
  await expect(resume).toBeDisabled();
  await page.getByRole("button", { name: "手动更新", exact: true }).click();
  await expect(page.getByText(updateCommand, { exact: true })).toBeVisible();
  await expect(page.getByRole("group", { name: "对话记录" }).getByRole("article").first()).toBeVisible();
  await page.getByRole("button", { name: "更新并继续" }).click();
  await expect(input).toBeEnabled();
  await expect(input).toHaveValue("Keep this unsent QA draft");
  await expect(input).toBeFocused();
  expect(native.updates()).toBe(1);
  expect(prompts).toBe(0);
});

for (const reason of ["active_chats", "updating"] as const) {
  test(`a temporary ${reason} blocker can be rechecked without opening manual steps`, async ({ page }) => {
    const native = await cliUpdateStandIn(page, reason);
    await page.goto("/");
    await openStreamingConversation(page);
    const check = page.getByRole("button", { name: "检查并继续" });
    await expect(check).toBeVisible();
    await expect(check).toHaveAttribute("data-variant", "primary");
    await expect(page.locator(".cli-update-command")).toHaveCount(0);
    await expect(page.getByRole("group", { name: "对话记录" }).getByRole("article").first()).toBeVisible();
    native.clearBlocker();
    await check.click();
    await expect(page.getByRole("button", { name: "更新并继续" })).toBeVisible();
    await expect(page.locator(".cli-update-command")).toHaveCount(0);
    expect(native.updates()).toBe(0);
  });
}
