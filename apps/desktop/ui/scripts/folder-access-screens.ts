import type { Page } from "@playwright/test";

import type { Shot } from "./screen-capture.ts";
import { homeTitle, openSourceSettings } from "./screen-navigation.ts";

/**
 * The design sample, read by the real engine. A project in a folder macOS protects, before Catch
 * reads there and after macOS refused (ADR-0011).
 */
export const server = "design";
/** Only macOS builds of the engine protect folders (crates/engine/src/folders.rs). */
export const platform = "darwin";

/** The engine keeps catch-playground's conversations apart while it may not read their folder. */
const openPending = (page: Page) =>
  page
    .getByRole("navigation", { name: "页面" })
    .getByRole("button", { name: /^待确认归属/ })
    .click();

export const shots: Shot[] = [
  { file: "extra-home-protected-folder.png", light: true, start: "folders-unasked", act: homeTitle },
  {
    file: "extra-project-protected-folder.png",
    light: true,
    start: "folders-unasked",
    act: async (page) => {
      await openPending(page);
      await page.getByRole("button", { name: "允许访问下载", exact: true }).waitFor();
    },
  },
  {
    file: "extra-project-protected-folder-denied.png",
    // The user let Catch in, and the system now refuses it the Downloads.
    faults: { unreadable: ["Downloads"] },
    act: async (page) => {
      await openPending(page);
      await page.getByRole("button", { name: "打开系统设置" }).waitFor();
    },
  },
  {
    file: "extra-settings-protected-folder.png",
    start: "folders-unasked",
    act: async (page) => {
      await openSourceSettings(page);
      await page.getByRole("list", { name: "受 macOS 保护的文件夹" }).scrollIntoViewIfNeeded();
    },
  },
];
