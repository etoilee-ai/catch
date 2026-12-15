import type { Page } from "@playwright/test";
import type { Shot } from "./screen-capture.ts";
import { openStreamingConversation } from "./screen-navigation.ts";

export const server = "design";

async function returnFromLibrary(page: Page) {
  await openStreamingConversation(page);
  await page.getByRole("button", { name: "阅读会话库" }).click();
  await page.locator(".library-author").first().waitFor();
  await page.getByRole("button", { name: "← 返回全部项目" }).click();
  await page.locator(".transcript-row").first().waitFor();
}

export const shots: Shot[] = [
  {
    file: "extra-conversation-before-library.png",
    start: "markdown-library",
    act: openStreamingConversation,
  },
  {
    file: "extra-conversation-return-from-library.png",
    light: true,
    start: "markdown-library",
    act: returnFromLibrary,
  },
];
