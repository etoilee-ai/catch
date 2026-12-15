import type { Shot } from "./screen-capture.ts";
import { homeTitle, openSourceSettings, showAllProjects } from "./screen-navigation.ts";

/** The design sample, read by the real engine, before and after the user lets Catch into the Downloads. */
export const server = "design";
/** Only macOS builds of the engine protect folders (crates/engine/src/folders.rs). */
export const platform = "darwin";

/** Pending identities remain readable; permission confirms only the intact worktrees. */
export const shots: Shot[] = [
  {
    file: "extra-grouping-library-entry.png",
    light: true,
    start: "folders-unasked",
    prepare: async (engine) => {
      await engine.call("setMarkdownGeneration", { enabled: true });
    },
    act: async (page) => {
      await page
        .getByRole("navigation", { name: "页面" })
        .getByRole("button", { name: /^待确认归属（\d+）$/ })
        .click();
      await page.getByRole("button", { name: /^把 Codex 适配器改成流式读取/ }).click();
      await page.getByRole("button", { name: "阅读会话库", exact: true }).hover();
      await page.getByRole("tooltip").filter({ hasText: "阅读会话库" }).waitFor();
    },
  },
  { file: "extra-grouping-home.png", light: true, start: "folders-unasked", act: homeTitle },
  { file: "extra-grouping-settings.png", light: true, start: "folders-unasked", act: openSourceSettings },
  {
    file: "extra-grouping-detail.png",
    light: true,
    start: "folders-unasked",
    act: async (page) => {
      const rail = page.getByRole("navigation", { name: "页面" });
      await rail.getByRole("button", { name: /^待确认归属（\d+）$/ }).click();
      await page.getByRole("heading", { name: "待确认归属", exact: true }).waitFor();
    },
  },
  {
    file: "extra-project-grouping-pending.png",
    light: true,
    start: "folders-unasked",
    act: async (page) => {
      await showAllProjects(page);
      await page.getByRole("button", { name: "允许访问下载" }).waitFor();
    },
  },
  {
    file: "extra-project-grouping-allowed.png",
    light: true,
    start: "folders-unasked",
    act: async (page) => {
      await showAllProjects(page);
      await page.getByRole("button", { name: "允许访问下载" }).click();
      await page
        .getByRole("navigation", { name: "页面" })
        .getByRole("button", { name: "catch-playground" })
        .waitFor();
      await page.getByRole("button", { name: "允许访问下载" }).waitFor({ state: "hidden" });
    },
  },
  {
    // Let in before, the Downloads now refuse Catch, as when access is turned off in System Settings.
    file: "extra-project-grouping-denied.png",
    light: true,
    faults: { unreadable: ["Downloads"] },
    act: async (page) => {
      await showAllProjects(page);
      await page.getByRole("button", { name: "打开系统设置" }).waitFor();
    },
  },
];
