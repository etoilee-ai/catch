import { expect, type Page } from "@playwright/test";
import { commandCopyStandIn } from "../e2e-engine/design/command-copy-native.ts";
import { openStreamingConversation } from "../e2e-engine/design/sample.ts";
import type { Shot } from "./screen-capture.ts";

export const server = "design";

async function openCommands(page: Page, width = 960) {
  await page.setViewportSize({ width, height: 720 });
  await openStreamingConversation(page);
  await page.getByRole("button", { name: "查看手动更新步骤" }).click();
  await expect(page.locator(".cli-update-command")).toHaveCount(2);
}

export const shots: Shot[] = [
  {
    file: "extra-command-copy.png",
    light: true,
    setup: (page) => commandCopyStandIn(page),
    act: (page) => openCommands(page),
  },
  {
    file: "extra-command-copy-focus.png",
    light: true,
    setup: (page) => commandCopyStandIn(page),
    act: async (page) => {
      await openCommands(page);
      await page.getByRole("button", { name: "复制 Homebrew 更新命令" }).focus();
    },
  },
  {
    file: "extra-command-copy-copied.png",
    light: true,
    setup: (page) => commandCopyStandIn(page),
    act: async (page) => {
      await openCommands(page);
      const copy = page.getByRole("button", { name: "复制 npm 更新命令" });
      await copy.click();
      await expect(copy).toHaveText("已复制");
      await page.mouse.move(0, 0);
      await copy.blur();
      await copy.focus();
    },
  },
  {
    file: "extra-command-copy-pending.png",
    light: true,
    setup: (page) => commandCopyStandIn(page, "pending"),
    act: async (page) => {
      await openCommands(page);
      const copy = page.getByRole("button", { name: "复制 npm 更新命令" });
      await copy.click();
      await expect(copy).toHaveAttribute("aria-busy", "true");
      await copy.locator(".spinner").waitFor();
      await page.mouse.move(0, 0);
      await copy.blur();
    },
  },
  {
    file: "extra-command-copy-failed.png",
    light: true,
    setup: (page) => commandCopyStandIn(page, "failed"),
    act: async (page) => {
      await openCommands(page);
      const copy = page.getByRole("button", { name: "复制 npm 更新命令" });
      await copy.click();
      await expect(page.getByRole("alert")).toHaveText("未能复制，请重试。");
      await page.mouse.move(0, 0);
      await copy.blur();
      await copy.focus();
    },
  },
  {
    file: "extra-command-copy-narrow-english.png",
    locale: "en-US",
    light: true,
    setup: (page) => commandCopyStandIn(page),
    act: async (page) => {
      await page.setViewportSize({ width: 720, height: 720 });
      await page.getByRole("button", { name: "catch-playground", exact: true }).click();
      await page.getByRole("button", { name: /^把 Codex 适配器改成流式读取/ }).click();
      await page.getByRole("button", { name: "View manual update steps" }).click();
      await expect(page.locator(".cli-update-command")).toHaveCount(2);
      await page.getByRole("button", { name: "Copy Homebrew update command" }).focus();
    },
  },
];
