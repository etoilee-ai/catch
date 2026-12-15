import { cliInstallStandIn } from "./cli-install-native";
import { cliUpdateStandIn } from "./cli-update-native";
import { openStreamingConversation } from "./sample";
import { settled } from "../support/settle";
import { controlAgent, expect, test } from "./test";

for (const kind of ["update", "install", "login"] as const) {
  test(`unconfirmed ${kind} cleanup pauses recovery and keeps history and diagnostics readable`, async ({
    page,
  }) => {
    if (kind === "login") await controlAgent({ open: "login_required" });
    const native =
      kind === "update"
        ? await cliUpdateStandIn(page, "unconfirmed")
        : await cliInstallStandIn(page, kind === "login" ? "login-unconfirmed" : "unconfirmed");
    let prompts = 0;
    page.on("request", (request) => {
      if (request.url().endsWith("/api/chatPrompt")) prompts++;
    });
    await page.goto("/");
    await openStreamingConversation(page);
    if (kind === "login") await page.getByRole("button", { name: "接着做", exact: true }).click();
    if (kind === "login") await settled(page);
    const name = kind === "update" ? "更新并继续" : kind === "install" ? "安装 Codex CLI" : "登录 Codex";
    await page.getByRole("button", { name, exact: true }).click();
    const alert = page.getByRole("alert");
    await expect(alert).toContainText("退出并重新打开 Catch");
    await expect(page.getByRole("button", { name, exact: true })).toHaveCount(0);
    await page.evaluate(() =>
      (globalThis as unknown as { dispatchEvent(event: Event): void }).dispatchEvent(new Event("focus")),
    );
    await expect(page.getByRole("heading", { name: "CLI 操作已暂停" })).toBeVisible();
    await expect(page.getByRole("group", { name: "对话记录" }).getByRole("article").first()).toBeVisible();
    await alert.getByRole("button", { name: "详情" }).click();
    await expect(page.getByText("BACKEND_EXIT_UNCONFIRMED", { exact: true })).toBeVisible();
    expect(
      "updates" in native ? native.updates() : kind === "login" ? native.logins() : native.installs(),
    ).toBe(1);
    expect(prompts).toBe(0);
  });
}
