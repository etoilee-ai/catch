import { expect } from "@playwright/test";
import { cliInstallStandIn } from "../e2e-engine/design/cli-install-native.ts";
import { openStreamingConversation } from "../e2e-engine/design/sample.ts";
import type { Shot } from "./screen-capture.ts";
import { emptyStore } from "./screen-prepare.ts";

export const server = "design";
export const shots: Shot[] = [
  {
    file: "extra-cli-install-first-run.png",
    light: true,
    start: "first-run",
    prepare: emptyStore,
    setup: (page) => cliInstallStandIn(page).then(() => {}),
    act: async (page) => {
      await expect(page.getByRole("button", { name: "安装 Codex CLI", exact: true })).toBeVisible();
    },
  },
  ...(["missing", "pending", "failed", "auth"] as const).map((state): Shot => ({
    file: `extra-cli-install-${state}.png`,
    light: true,
    setup: (page) => cliInstallStandIn(page, state === "auth" ? "missing" : state).then(() => {}),
    act: async (page) => {
      await openStreamingConversation(page);
      await expect(page.getByRole("heading", { name: "需要安装 Codex CLI" })).toBeVisible();
      if (state !== "missing")
        await page.getByRole("button", { name: "安装 Codex CLI", exact: true }).click();
      if (state === "auth")
        await expect(page.getByRole("button", { name: "登录 Codex", exact: true })).toBeVisible();
      if (state === "failed") await expect(page.getByRole("alert")).toBeVisible();
      if (state === "pending") await expect(page.getByRole("button", { name: "取消安装" })).toBeVisible();
      await page.mouse.move(0, 0);
    },
  })),
];
