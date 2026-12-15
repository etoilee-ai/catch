import type { Page } from "@playwright/test";

import type { Shot } from "./screen-capture.ts";
import { continueHere, send } from "../e2e-engine/content/conversation.ts";
import { openReferences } from "./screen-navigation.ts";

/** The content fixture, read by the real engine: the scripted agent reviews a change. */
export const server = "content";

/** Reopens the adapter task and has the scripted agent change three files at once. */
const review = async (page: Page) => {
  await openReferences(page);
  await continueHere(page);
  await send(page, "please review the change");
  await page.getByText("Switched codex.mjs to streaming reads.").waitFor();
};

export const shots: Shot[] = [
  {
    file: "extra-tool-diff.png",
    light: true,
    act: async (page) => {
      await review(page);
      const tools = page.locator("details.tool-run").filter({ hasText: "修改文件 1 次" }).last();
      await tools.locator(":scope > summary").click();
      const tool = tools.locator("details.message-tool").first();
      await tool.locator("summary").first().click();
      await tool.getByRole("button", { name: "展开完整输出" }).click();
      await tool.locator(".file-diff [data-line]").first().waitFor();
      await tool.locator(".chat-diff").first().scrollIntoViewIfNeeded();
    },
  },
  {
    file: "extra-turn-diff.png",
    light: true,
    act: async (page) => {
      await review(page);
      await page.getByText("查看本轮变更", { exact: true }).click();
      await page.locator(".turn-changes .file-diff [data-line]").first().waitFor();
      await page.locator(".turn-changes").scrollIntoViewIfNeeded();
    },
  },
];
