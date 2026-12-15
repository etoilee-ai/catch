import { expect } from "@playwright/test";
import { cliUpdateStandIn } from "../e2e-engine/design/cli-update-native.ts";
import { commandCopyStandIn } from "../e2e-engine/design/command-copy-native.ts";
import { openStreamingConversation } from "../e2e-engine/design/sample.ts";
import type { Shot } from "./screen-capture.ts";

export const server = "design";

export const shots: Shot[] = [
  {
    file: "extra-cli-update-spacing-expanded.png",
    light: true,
    setup: async (page) => {
      await cliUpdateStandIn(page, "unknown");
    },
    act: async (page) => {
      await openStreamingConversation(page);
      await page.getByRole("button", { name: "查看手动更新步骤" }).click();
      await page.getByRole("button", { name: "收起手动更新步骤" }).blur();
      await page.mouse.move(0, 0);
      await expect(page.locator(".cli-update-command")).toHaveCount(2);
    },
  },
  {
    file: "extra-cli-update-spacing-narrow.png",
    locale: "en-US",
    light: true,
    setup: (page) => commandCopyStandIn(page),
    act: async (page) => {
      await page.setViewportSize({ width: 720, height: 720 });
      await page.getByRole("button", { name: "catch-playground", exact: true }).click();
      await page.getByRole("button", { name: /^把 Codex 适配器改成流式读取/ }).click();
      await page.getByRole("button", { name: "View manual update steps" }).click();
      await page.getByRole("button", { name: "Hide manual update steps" }).blur();
      await page.mouse.move(0, 0);
      await expect(page.locator(".cli-update-command")).toHaveCount(2);
    },
  },
];
