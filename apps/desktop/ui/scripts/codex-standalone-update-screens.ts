import { expect } from "@playwright/test";
import { cliUpdateStandIn, standaloneUpdateCommand } from "../e2e-engine/design/cli-update-native.ts";
import { openStreamingConversation } from "../e2e-engine/design/sample.ts";
import type { Shot } from "./screen-capture.ts";

export const server = "design";

export const shots: Shot[] = (["automatic", "pending", "failed", "manual", "recovered"] as const).map(
  (state): Shot => ({
    file: `extra-codex-standalone-${state}.png`,
    light: true,
    setup: async (page) => {
      await cliUpdateStandIn(
        page,
        state === "manual" ? "failed" : state === "recovered" ? "automatic" : state,
        { method: "native", command: standaloneUpdateCommand },
      );
    },
    act: async (page) => {
      await openStreamingConversation(page);
      const update = page.getByRole("button", { name: "更新并继续" });
      await expect(update).toBeVisible();
      if (state === "automatic") return;
      await update.click();
      if (state === "pending") {
        await expect(update).toHaveAttribute("aria-busy", "true");
        return;
      }
      if (state === "recovered") {
        await expect(page.getByRole("textbox", { name: "给 Agent 的消息" })).toBeEnabled();
        return;
      }
      await expect(page.getByRole("alert")).toContainText("更新未完成");
      if (state === "manual") {
        await page.getByRole("button", { name: "手动更新", exact: true }).click();
        await expect(page.getByRole("button", { name: "复制原生安装更新命令" })).toBeVisible();
      }
    },
  }),
);
