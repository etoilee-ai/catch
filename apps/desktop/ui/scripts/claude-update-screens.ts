import { expect } from "@playwright/test";
import {
  claudeUpdateStandIn,
  openClaudeConversation,
  requestClaudeUpdate,
} from "../e2e-engine/design/claude-update-native.ts";
import type { Shot } from "./screen-capture.ts";

export const server = "design";
const before = process.env.CATCH_CLAUDE_UPDATE_BEFORE === "1";

export const shots: Shot[] = [
  {
    file: "extra-claude-update-menu.png",
    light: true,
    act: async (page) => {
      await openClaudeConversation(page);
      await page.getByRole("button", { name: "换个 Agent 接着做或复制上下文" }).click();
      await expect(page.getByRole("menu")).toBeVisible();
    },
  },
  ...(before
    ? []
    : ([
        {
          file: "extra-claude-update.png",
          light: true,
          setup: async (page) => {
            await claudeUpdateStandIn(page);
          },
          act: async (page) => {
            await openClaudeConversation(page);
            await requestClaudeUpdate(page);
            await expect(page.getByRole("button", { name: "更新 Claude Code CLI" })).toBeVisible();
          },
        },
        {
          file: "extra-claude-update-pending.png",
          light: true,
          setup: async (page) => {
            await claudeUpdateStandIn(page, "native", "pending");
          },
          act: async (page) => {
            await openClaudeConversation(page);
            await requestClaudeUpdate(page);
            const update = page.getByRole("button", { name: "更新 Claude Code CLI" });
            await update.click();
            await expect(update).toHaveAttribute("aria-busy", "true");
          },
        },
        {
          file: "extra-claude-update-manual.png",
          light: true,
          setup: async (page) => {
            await claudeUpdateStandIn(page, "winget", "manual");
          },
          act: async (page) => {
            await openClaudeConversation(page);
            await requestClaudeUpdate(page);
            await expect(page.getByRole("button", { name: "查看手动更新步骤" })).toBeVisible();
          },
        },
        {
          file: "extra-claude-update-failed.png",
          light: true,
          setup: async (page) => {
            await claudeUpdateStandIn(page, "native", "failed");
          },
          act: async (page) => {
            await openClaudeConversation(page);
            await requestClaudeUpdate(page);
            await page.getByRole("button", { name: "更新 Claude Code CLI" }).click();
            await expect(page.getByRole("alert")).toContainText("更新未完成");
          },
        },
        {
          file: "extra-claude-update-recovered.png",
          light: true,
          setup: async (page) => {
            await claudeUpdateStandIn(page);
          },
          act: async (page) => {
            await openClaudeConversation(page);
            await requestClaudeUpdate(page);
            await page.getByRole("button", { name: "更新 Claude Code CLI" }).click();
            await expect(page.getByText("Claude Code CLI 已更新至 2.1.332")).toBeVisible();
          },
        },
      ] satisfies Shot[])),
];
