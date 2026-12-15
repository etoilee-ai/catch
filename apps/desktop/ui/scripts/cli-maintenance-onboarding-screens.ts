import { expect } from "@playwright/test";
import { cliInstallStandIn } from "../e2e-engine/design/cli-install-native.ts";
import type { Shot } from "./screen-capture.ts";
import { emptyStore } from "./screen-prepare.ts";

export const server = "design";
export const shots: Shot[] = (["zh-CN", "en-US"] as const).map((locale) => ({
  file: `extra-${locale === "en-US" ? "en-" : ""}cli-maintenance-stopped-first-run.png`,
  locale,
  light: true,
  start: "first-run",
  prepare: emptyStore,
  setup: async (page) => {
    await cliInstallStandIn(page);
    await page.route("**/__engine/api/chatCliInstallPlan", (route) =>
      route.fulfill({
        json: { error: { kind: "shutdown", reason: "unconfirmed" } },
      }),
    );
  },
  act: async (page) => {
    await expect(
      page.getByRole("heading", { name: locale === "en-US" ? "CLI operations paused" : "CLI 操作已暂停" }),
    ).toBeVisible();
    await expect(page.getByRole("alert")).toContainText(
      locale === "en-US" ? "Quit and reopen Catch" : "退出并重新打开 Catch",
    );
  },
}));
