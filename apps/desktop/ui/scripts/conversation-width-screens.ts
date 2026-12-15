import type { Page } from "@playwright/test";

import { continueHere } from "../e2e-engine/support/chat.ts";
import type { Shot } from "./screen-capture.ts";
import { openStreamingConversation } from "./screen-navigation.ts";

export const server = "design";

const openWide = async (page: Page) => {
  await page.setViewportSize({ width: 1920, height: 800 });
  await page
    .getByRole("navigation", { name: "页面" })
    .getByRole("button", { name: "catch-playground", exact: true })
    .click();
  await page.getByRole("button", { name: /^把 Codex 适配器改成流式读取/ }).click();
};

export const shots: Shot[] = [
  { file: "extra-conversation-fluid-standard.png", act: openStreamingConversation },
  { file: "extra-conversation-fluid-wide.png", light: true, act: openWide },
  {
    file: "extra-conversation-fluid-focused.png",
    act: async (page) => {
      await openWide(page);
      await page.getByRole("button", { name: "专注对话", exact: true }).click();
      await page.getByRole("button", { name: "还原分栏", exact: true }).waitFor();
      await page.mouse.move(0, 0);
    },
  },
  {
    file: "extra-conversation-fluid-connected.png",
    act: async (page) => {
      await openWide(page);
      await continueHere(page);
    },
  },
  {
    file: "extra-conversation-fluid-narrow.png",
    act: async (page) => {
      await page.setViewportSize({ width: 720, height: 650 });
      await openStreamingConversation(page);
    },
  },
];
