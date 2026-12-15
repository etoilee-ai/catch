import { expect } from "@playwright/test";
import { releaseNotesSample } from "../e2e-engine/design/release-notes-sample.ts";
import { updateStandIn } from "../e2e-engine/design/native-stand-in.ts";
import type { Shot } from "./screen-capture.ts";

export const server = "design";
export const shots: Shot[] = ["downloading", "downloaded", "installing", "failed"].map((state) => ({
  file: `extra-settings-release-notes-card-${state}.png`,
  light: true,
  setup: (page) =>
    updateStandIn(
      page,
      state === "failed",
      false,
      releaseNotesSample.replace("0.1.11", "0.1.1"),
      state === "downloading" || state === "installing" ? state : undefined,
    ),
  act: async (page) => {
    await page.getByRole("button", { name: /^设置(?:，有未读更新)?$/ }).click();
    await page.getByText("同步响应", { exact: true }).waitFor();
    await expect(page.locator(".skeleton")).toHaveCount(0);
    if (state === "downloading") await page.getByRole("progressbar").waitFor();
    else await page.getByRole("button", { name: "重启更新" }).waitFor();
    if (state === "failed" || state === "installing") {
      await page.getByRole("button", { name: "重启更新" }).click();
      if (state === "failed") await page.getByRole("alert").waitFor();
      else await page.getByRole("status").filter({ hasText: "正在安装并重启" }).waitFor();
    }
    await page.getByText("软件更新", { exact: true }).evaluate((element) => {
      const heading = element as unknown as { scrollIntoView(options: { block: "start" }): void };
      heading.scrollIntoView({ block: "start" });
    });
  },
}));
