import type { Page } from "@playwright/test";
import type { Shot } from "./screen-capture.ts";
import { inlineJson } from "../e2e-engine/content/conversation.ts";
import { openReferences } from "./screen-navigation.ts";

/** The content fixture, read by the real engine. */
export const server = "content";

export const openInlineJson = async (page: Page) => {
  await openReferences(page);
  await page.locator(".message-text code").filter({ hasText: inlineJson }).scrollIntoViewIfNeeded();
};
export const shots: Shot[] = [
  {
    file: "extra-conversation-inline-json.png",
    light: true,
    act: openInlineJson,
  },
  {
    file: "extra-conversation-inline-json-narrow.png",
    light: true,
    act: async (page) => {
      await page.setViewportSize({ width: 720, height: 720 });
      await openInlineJson(page);
    },
  },
];
