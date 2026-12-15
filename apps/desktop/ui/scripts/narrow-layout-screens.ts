import type { Page } from "@playwright/test";

import type { Shot } from "./screen-capture.ts";
import { isolatedCodex } from "../e2e-engine/design/sample.ts";

async function openConversation(page: Page) {
  await page.getByRole("button", { name: "catch-playground", exact: true }).click();
  await page.getByRole("button", { name: /^把 Codex 适配器改成流式读取/ }).click();
}

/** The design sample, read by the real engine. */
export const server = "design";

export const shots: Shot[] = [
  {
    file: "extra-home-minimum-window.png",
    locale: "en-US",
    light: true,
    act: async (page) => {
      await page.setViewportSize({ width: 720, height: 480 });
      await page.getByRole("heading", { name: /conversations in .* projects today/ }).waitFor();
    },
  },
  {
    file: "extra-project-recent-english.png",
    locale: "en-US",
    light: true,
    act: async (page) => {
      await page.setViewportSize({ width: 1100, height: 720 });
      await openConversation(page);
      await page.getByText("18 minutes ago", { exact: true }).waitFor();
    },
  },
  {
    file: "extra-project-compact-titles.png",
    locale: "en-US",
    light: true,
    act: async (page) => {
      await page.setViewportSize({ width: 720, height: 480 });
      await page.getByRole("button", { name: "catch-playground", exact: true }).click();
      await page.getByRole("button", { name: /^把 Codex 适配器改成流式读取/ }).waitFor();
    },
  },
  {
    file: "extra-conversation-inline-split.png",
    light: true,
    act: async (page) => {
      await page.setViewportSize({ width: 1128, height: 650 });
      await openConversation(page);
      await page.locator(".transcript-line").waitFor();
    },
  },
  {
    file: "extra-conversation-mode-menu.png",
    light: true,
    act: async (page) => {
      await page.setViewportSize({ width: 1001, height: 650 });
      await openConversation(page);
      await page.getByRole("button", { name: "精简", exact: true }).click();
      await page.getByRole("menuitemradio", { name: "只看我说的" }).waitFor();
      await page.mouse.move(0, 0);
    },
  },
  {
    file: "extra-conversation-compact-split.png",
    locale: "en-US",
    light: true,
    act: async (page) => {
      await page.setViewportSize({ width: 1100, height: 720 });
      await openConversation(page);
      await page.getByRole("button", { name: "Find in conversation" }).waitFor();
      await page.locator(".transcript").evaluate((element) => {
        (element as unknown as { scrollTop: number }).scrollTop = 0;
      });
    },
  },
  {
    file: "extra-conversation-minimum-window.png",
    locale: "en-US",
    light: true,
    act: async (page) => {
      await page.setViewportSize({ width: 720, height: 480 });
      await openConversation(page);
      await page.getByRole("button", { name: "Conversations", exact: true }).waitFor();
    },
  },
  {
    file: "extra-artifacts-minimum-window.png",
    locale: "en-US",
    light: true,
    act: async (page) => {
      await page.setViewportSize({ width: 720, height: 480 });
      await page.getByRole("button", { name: "Artifacts", exact: true }).click();
      await page.getByRole("button", { name: "issues.csv", exact: true }).waitFor();
    },
  },
  {
    file: "extra-settings-sources-minimum-window.png",
    locale: "en-US",
    light: true,
    faults: isolatedCodex,
    act: async (page) => {
      await page.setViewportSize({ width: 720, height: 480 });
      await page.getByRole("button", { name: "Settings", exact: true }).click();
      await page.getByRole("button", { name: "Sources and projects", exact: true }).click();
      await page.locator("code.settings-path").filter({ hasText: "~/.codex/sessions" }).waitFor();
    },
  },
];
