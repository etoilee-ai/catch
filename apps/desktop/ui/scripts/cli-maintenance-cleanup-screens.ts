import { expect, type Page } from "@playwright/test";
import { cliInstallStandIn } from "../e2e-engine/design/cli-install-native.ts";
import { cliUpdateStandIn } from "../e2e-engine/design/cli-update-native.ts";
import { openStreamingConversation } from "../e2e-engine/design/sample.ts";
import type { Shot } from "./screen-capture.ts";

export const server = "design";
export const shots: Shot[] = (["zh-CN", "en-US"] as const).flatMap((locale) => {
  const english = locale === "en-US";
  return (["update", "install", "login", "update-read", "install-read"] as const).map((state) => ({
    file: `extra-${english ? "en-" : ""}cli-maintenance-stopped-${state}.png`,
    locale,
    light: true,
    prepare: state === "login" ? (engine) => engine.controlAgent({ open: "login_required" }) : undefined,
    setup: async (page) => {
      if (state.startsWith("update")) await cliUpdateStandIn(page, "unconfirmed");
      else await cliInstallStandIn(page, state === "login" ? "login-unconfirmed" : "unconfirmed");
      if (state.endsWith("-read")) {
        const method = state === "update-read" ? "chatCliUpdatePlan" : "chatCliInstallPlan";
        await page.route(`**/__engine/api/${method}`, (route) =>
          route.fulfill({
            json: { error: { kind: "shutdown", reason: "unconfirmed" } },
          }),
        );
      }
    },
    act: async (page) => {
      await openConversation(page, english);
      if (state === "login") {
        await page.getByRole("button", { name: english ? "Continue" : "接着做", exact: true }).click();
        await page
          .getByRole("button", { name: english ? "Sign in to Codex" : "登录 Codex", exact: true })
          .click();
      } else if (!state.endsWith("-read")) {
        const name =
          state === "update"
            ? english
              ? "Update and continue"
              : "更新并继续"
            : english
              ? "Install Codex CLI"
              : "安装 Codex CLI";
        await page.getByRole("button", { name, exact: true }).click();
      }
      await expect(
        page.getByRole("heading", { name: english ? "CLI operations paused" : "CLI 操作已暂停" }),
      ).toBeVisible();
      await expect(page.getByRole("alert")).toContainText(
        english ? "Quit and reopen Catch" : "退出并重新打开 Catch",
      );
      await expect(
        page
          .getByRole("group", { name: english ? "Conversation transcript" : "对话记录" })
          .getByRole("article")
          .first(),
      ).toBeVisible();
      await page.mouse.move(0, 0);
    },
  }));
});

async function openConversation(page: Page, english: boolean) {
  if (!english) return openStreamingConversation(page);
  await page
    .getByRole("navigation", { name: "Pages" })
    .getByRole("button", { name: "All projects", exact: true })
    .click();
  await page.getByRole("button", { name: /^把 Codex 适配器改成流式读取/ }).click();
}
