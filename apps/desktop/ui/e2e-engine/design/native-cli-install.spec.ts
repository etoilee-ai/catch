import { cliInstallStandIn } from "./cli-install-native";
import { openStreamingConversation } from "./sample";
import { expect, test } from "./test";

test("first install verifies, requires sign-in, and resumes the original conversation without a prompt", async ({
  page,
}) => {
  const native = await cliInstallStandIn(page);
  let prompts = 0;
  page.on("request", (request) => {
    if (request.url().endsWith("/api/chatPrompt")) prompts++;
  });
  await page.goto("/");
  await openStreamingConversation(page);
  const history = page.getByRole("group", { name: "对话记录" });
  await expect(history.getByRole("article").first()).toBeVisible();
  await page.getByRole("button", { name: "安装 Codex CLI", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Codex CLI 已安装，需要登录" })).toBeVisible();
  await page.getByRole("button", { name: "登录 Codex", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "给 Agent 的消息" })).toBeEnabled();
  await expect(history.getByRole("article").first()).toBeVisible();
  expect(native.installs()).toBe(1);
  expect(native.logins()).toBe(1);
  expect(prompts).toBe(0);
});

test("a pending install can be cancelled and leaves history readable", async ({ page }) => {
  const native = await cliInstallStandIn(page, "pending");
  await page.goto("/");
  await openStreamingConversation(page);
  const install = page.getByRole("button", { name: "安装 Codex CLI", exact: true });
  await install.click();
  await expect(install).toHaveAttribute("aria-busy", "true");
  await install.evaluate((button) => (button as unknown as { click(): void }).click());
  await page.getByRole("button", { name: "取消安装" }).click();
  await expect(page.getByRole("alert")).toContainText("已取消安装");
  await expect(page.getByRole("group", { name: "对话记录" }).getByRole("article").first()).toBeVisible();
  expect(native.installs()).toBe(1);
});

test("installing after a CLI disappears preserves the existing draft and reconnects automatically", async ({
  page,
}) => {
  const native = await cliInstallStandIn(page, "reconnect");
  let prompts = 0;
  page.on("request", (request) => {
    if (request.url().endsWith("/api/chatPrompt")) prompts++;
  });
  await page.goto("/");
  await openStreamingConversation(page);
  await page.getByRole("button", { name: "接着做", exact: true }).click();
  const input = page.getByRole("textbox", { name: "给 Agent 的消息" });
  await expect(input).toBeEnabled();
  await input.fill("Keep this unsent first-install draft");
  await page.getByRole("button", { name: "换个 Agent 接着做或复制上下文" }).click();
  await page.getByRole("menuitem", { name: "关闭连接" }).click();
  const resume = page.getByRole("button", { name: "接着做", exact: true });
  await expect(resume).toBeEnabled();
  native.removedExternally();
  await resume.click();
  await page.getByRole("button", { name: "安装 Codex CLI", exact: true }).click();
  await page.getByRole("button", { name: "登录 Codex", exact: true }).click();
  await expect(input).toBeEnabled();
  await expect(input).toHaveValue("Keep this unsent first-install draft");
  await expect(input).toBeFocused();
  expect(prompts).toBe(0);
});

for (const theme of ["light", "dark"] as const) {
  test(`failed installation keeps manual guidance and diagnostics collapsed in ${theme}`, async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme: theme });
    await cliInstallStandIn(page, "failed");
    await page.goto("/");
    await openStreamingConversation(page);
    await page.getByRole("button", { name: "安装 Codex CLI", exact: true }).click();
    await expect(page.getByRole("alert")).toContainText("完整性检查未通过");
    await expect(page.getByRole("button", { name: "重试安装" })).toBeEnabled();
    await expect(page.getByText("installer SHA-256 mismatch", { exact: true })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "打开官方指引" })).not.toBeVisible();
    await page.getByText("手动安装", { exact: true }).click();
    await expect(page.getByRole("button", { name: "打开官方指引" })).toBeVisible();
  });
}
