import type { Page } from "@playwright/test";

import { titles } from "../e2e-engine/content/conversation.ts";
import type { Shot } from "./screen-capture.ts";
import { openReferences, openTitled } from "./screen-navigation.ts";

/** The content fixture, read by the real engine. */
export const server = "content";

const reference = /^预览文件：(.*\/)?codex\.mjs:2$/u;

const preview = (open: (page: Page) => Promise<void>) => async (page: Page) => {
  await open(page);
  await page.getByRole("button", { name: reference }).click();
  await page.getByRole("dialog", { name: "当前文件", exact: true }).waitFor();
};

/** A picture in Claude Code's scratchpad, which the server keeps in its temporary directory. */
const screenshot = (name: string) => async (page: Page) => {
  const picture = new RegExp(`^预览文件：.*/scratchpad/${name}\\.png$`, "u");
  await openTitled(titles.scratchpad)(page);
  await page.getByRole("button", { name: picture }).click();
  await page.getByRole("dialog", { name: "当前文件", exact: true }).waitFor();
};

export const shots: Shot[] = [
  {
    file: "extra-conversation-file-code-literals.png",
    light: true,
    act: async (page) => {
      await openReferences(page);
      await page.getByText("v1.2.3-beta+4", { exact: true }).scrollIntoViewIfNeeded();
    },
  },
  {
    file: "extra-conversation-file-references.png",
    light: true,
    act: async (page) => {
      await openReferences(page);
      await page.getByRole("button", { name: reference }).waitFor();
    },
  },
  { file: "extra-conversation-file-preview.png", light: true, act: preview(openReferences) },
  { file: "extra-conversation-file-missing.png", light: true, act: preview(openTitled(titles.gone)) },
  {
    file: "extra-conversation-file-narrow.png",
    light: true,
    act: async (page) => {
      await page.setViewportSize({ width: 720, height: 720 });
      await preview(openTitled(titles.deep))(page);
    },
  },
  { file: "extra-conversation-file-screenshot.png", light: true, act: screenshot("home") },
  { file: "extra-conversation-file-screenshot-error.png", light: true, act: screenshot("broken") },
];
