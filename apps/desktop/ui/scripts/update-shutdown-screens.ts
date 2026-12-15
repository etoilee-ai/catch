import { expect } from "@playwright/test";
import { quitStandIn, updateStandIn } from "../e2e-engine/design/native-stand-in.ts";
import type { Shot } from "./screen-capture.ts";

/** The design sample, read by the real engine; updates and quitting are the shell's (native stand-ins). */
export const server = "design";

export const shots: Shot[] = [
  {
    file: "extra-update-confirm.png",
    light: true,
    setup: (page) => updateStandIn(page, false, false, undefined, undefined, 2),
    act: async (page) => {
      await page.getByRole("button", { name: "重启更新 · v0.1.1" }).click();
      await page.getByRole("alertdialog", { name: "停止对话并更新？" }).waitFor();
    },
  },
  {
    file: "extra-update-confirm-pending.png",
    light: true,
    setup: (page) => updateStandIn(page, false, false, undefined, "installing", 2),
    act: async (page) => {
      await page.getByRole("button", { name: "重启更新 · v0.1.1" }).click();
      const update = page.getByRole("button", { name: "停止并更新" });
      await update.click();
      await expect(update).toHaveAttribute("aria-busy", "true");
      await page.waitForTimeout(500);
    },
  },
  {
    file: "extra-home-update-installing.png",
    light: true,
    setup: (page) => updateStandIn(page, false, false, undefined, "installing"),
    act: async (page) => {
      const update = page.getByRole("button", { name: "重启更新 · v0.1.1" });
      await update.click();
      await expect(update).toHaveAttribute("aria-busy", "true");
      await page.waitForTimeout(500);
    },
  },
  {
    file: "extra-settings-general-update-shutdown-failed.png",
    // Installing cannot confirm that the conversations and the sync stopped.
    setup: (page) => updateStandIn(page, true),
    act: async (page) => {
      await page.getByRole("button", { name: /^设置(?:，有未读更新)?$/ }).click();
      await page.getByRole("button", { name: "重启更新" }).click();
      await page.getByRole("alert").waitFor();
    },
  },
  {
    file: "extra-quit-confirm.png",
    light: true,
    setup: (page) => quitStandIn(page, 2),
    act: async (page) => {
      await page.getByRole("alertdialog", { name: "关闭 Catch？" }).waitFor();
    },
  },
  {
    file: "extra-quit-failed.png",
    light: true,
    setup: (page) => quitStandIn(page, 1, { failure: true }),
    act: async (page) => {
      await page.getByRole("button", { name: "继续关闭" }).click();
      await page.getByRole("alertdialog", { name: "还无法确认后台工作已结束" }).waitFor();
    },
  },
];
