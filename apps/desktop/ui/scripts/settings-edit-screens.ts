import type { Page } from "@playwright/test";

import type { Shot } from "./screen-capture.ts";
import { openSourceSettings } from "./screen-navigation.ts";

/** The design sample, read by the real engine. */
export const server = "design";

const openSettings = openSourceSettings;
const openEditor = async (page: Page) => {
  await openSettings(page);
  await page.getByRole("button", { name: "「catch-playground」的更多操作" }).click();
  await page.getByRole("menuitem", { name: "改名称和颜色" }).click();
  await page.getByRole("form", { name: "改名称和颜色" }).waitFor();
  await page.getByRole("form", { name: "改名称和颜色" }).scrollIntoViewIfNeeded();
};

export const shots: Shot[] = [
  { file: "extra-settings-project-editing.png", act: openEditor },
  {
    file: "extra-settings-project-saving.png",
    // The engine holds the save, so the form waits on it.
    prepare: (design) => design.control({ method: "changeProject", hold: true }),
    act: async (page) => {
      await openEditor(page);
      await page.getByRole("radio", { name: "蓝", exact: true }).check();
      await page.getByRole("button", { name: "保存", exact: true }).click();
      await page.locator('button[aria-busy="true"]').filter({ hasText: "保存" }).waitFor();
    },
  },
];
