import { expect } from "@playwright/test";
import { cliUpdateStandIn } from "../e2e-engine/design/cli-update-native.ts";
import { openStreamingConversation } from "../e2e-engine/design/sample.ts";
import type { Shot } from "./screen-capture.ts";

export const server = "design";
let downgrade = () => {};

export const shots: Shot[] = [
  ...(["active_chats", "updating"] as const).map((reason): Shot => ({
    file: `extra-cli-update-blocked-${reason}.png`,
    light: true,
    setup: async (page) => {
      await cliUpdateStandIn(page, reason);
    },
    act: async (page) => {
      await openStreamingConversation(page);
      await expect(page.getByRole("button", { name: "检查并继续" })).toBeVisible();
      await expect(page.locator(".cli-update-command")).toHaveCount(0);
    },
  })),
  {
    file: "extra-cli-update-check-hover.png",
    light: true,
    setup: async (page) => {
      await cliUpdateStandIn(page);
    },
    act: async (page) => {
      await openStreamingConversation(page);
      await page.getByRole("button", { name: "手动更新", exact: true }).click();
      await page.getByRole("button", { name: "检查并继续", exact: true }).hover();
    },
  },
  {
    file: "extra-cli-update-reconnect.png",
    light: true,
    setup: async (page) => {
      const native = await cliUpdateStandIn(page, "reconnect");
      downgrade = native.downgradedExternally;
    },
    act: async (page) => {
      await openStreamingConversation(page);
      await page.getByRole("button", { name: "接着做", exact: true }).click();
      const input = page.getByRole("textbox", { name: "给 Agent 的消息" });
      await expect(input).toBeEnabled();
      await input.fill("Keep this unsent QA draft");
      await page.getByRole("button", { name: "换个 Agent 接着做或复制上下文" }).click();
      await page.getByRole("menuitem", { name: "关闭连接" }).click();
      const resume = page.getByRole("button", { name: "接着做", exact: true });
      await expect(resume).toBeEnabled();
      downgrade();
      await resume.click();
      await expect(page.getByRole("button", { name: "更新并继续" })).toBeVisible();
    },
  },
  {
    file: "extra-cli-update-starting.png",
    light: true,
    setup: async (page) => {
      await cliUpdateStandIn(page, "starting");
    },
    act: async (page) => {
      await openStreamingConversation(page);
      await page.getByRole("button", { name: "更新并继续" }).click();
      await expect(page.getByText("有对话正在连接，请稍后重试更新。", { exact: true })).toBeVisible();
    },
  },
  {
    file: "extra-cli-update.png",
    light: true,
    setup: async (page) => {
      await cliUpdateStandIn(page);
    },
    act: async (page) => {
      await openStreamingConversation(page);
      await expect(page.getByRole("button", { name: "更新并继续" })).toBeVisible();
    },
  },
  {
    file: "extra-cli-update-pending.png",
    light: true,
    setup: async (page) => {
      await cliUpdateStandIn(page, "pending");
    },
    act: async (page) => {
      await openStreamingConversation(page);
      await page.getByRole("button", { name: "更新并继续" }).click();
      await expect(page.getByRole("button", { name: "更新并继续" })).toHaveAttribute("aria-busy", "true");
    },
  },
  {
    file: "extra-cli-update-manual.png",
    light: true,
    setup: async (page) => {
      await cliUpdateStandIn(page, "manual");
    },
    act: async (page) => {
      await openStreamingConversation(page);
      await expect(page.getByRole("button", { name: "查看手动更新步骤" })).toBeVisible();
    },
  },
  {
    file: "extra-cli-update-unknown.png",
    light: true,
    setup: async (page) => {
      await cliUpdateStandIn(page, "unknown");
    },
    act: async (page) => {
      await openStreamingConversation(page);
      await expect(page.getByRole("button", { name: "查看手动更新步骤" })).toBeVisible();
    },
  },
  {
    file: "extra-cli-update-failed.png",
    light: true,
    setup: async (page) => {
      await cliUpdateStandIn(page, "failed");
    },
    act: async (page) => {
      await openStreamingConversation(page);
      await page.getByRole("button", { name: "更新并继续" }).click();
      await expect(page.getByRole("alert")).toContainText("更新未完成");
    },
  },
  {
    file: "extra-cli-update-unknown-expanded.png",
    light: true,
    setup: async (page) => {
      await cliUpdateStandIn(page, "unknown");
    },
    act: async (page) => {
      await openStreamingConversation(page);
      await page.getByRole("button", { name: "查看手动更新步骤" }).click();
      await expect(page.locator(".cli-update-command")).toHaveCount(2);
    },
  },
  {
    file: "extra-cli-update-failed-expanded.png",
    light: true,
    setup: async (page) => {
      await cliUpdateStandIn(page, "failed");
    },
    act: async (page) => {
      await openStreamingConversation(page);
      await page.getByRole("button", { name: "更新并继续" }).click();
      await expect(page.getByRole("alert")).toContainText("更新未完成");
      await page.getByRole("button", { name: "手动更新", exact: true }).click();
      await expect(page.locator(".cli-update-command")).toHaveCount(1);
    },
  },
  {
    file: "extra-cli-update-recovered.png",
    light: true,
    setup: async (page) => {
      await cliUpdateStandIn(page);
    },
    act: async (page) => {
      await openStreamingConversation(page);
      await page.getByRole("button", { name: "更新并继续" }).click();
      await expect(page.getByRole("textbox", { name: "给 Agent 的消息" })).toBeEnabled();
    },
  },
];
