import { expect } from "@playwright/test";
import { cliInstallStandIn } from "../e2e-engine/design/cli-install-native.ts";
import { cliUpdateStandIn } from "../e2e-engine/design/cli-update-native.ts";
import { openStreamingConversation } from "../e2e-engine/design/sample.ts";
import type { Shot } from "./screen-capture.ts";

export const server = "design";
export const shots: Shot[] = (["zh-CN", "en-US"] as const).flatMap((locale) => {
  const english = locale === "en-US";
  const update = english ? "Update and continue" : "更新并继续";
  return (["changed", "unbound", "install-unbound"] as const).map((state) => ({
    file: `extra-${english ? "en-" : ""}cli-maintenance-${state}.png`,
    locale,
    light: true,
    setup: async (page) => {
      if (state === "install-unbound") await cliInstallStandIn(page, "unbound-update");
      else await cliUpdateStandIn(page, state === "changed" ? "plan_changed" : "unbound");
    },
    act: async (page) => {
      if (english) {
        await page
          .getByRole("navigation", { name: "Pages" })
          .getByRole("button", { name: "All projects", exact: true })
          .click();
        await page.getByRole("button", { name: /^把 Codex 适配器改成流式读取/ }).click();
      } else await openStreamingConversation(page);
      const action = page.getByRole("button", { name: update });
      if (state === "changed") {
        await action.click();
        await expect(page.getByRole("alert")).toContainText(
          english ? "The update plan changed" : "更新计划已变化",
        );
      } else {
        await expect(action).toBeDisabled();
        await expect(
          page.getByText(english ? /Catch couldn't confirm an update target/ : /没能确认可更新的 CLI/),
        ).toBeVisible();
      }
    },
  }));
});
