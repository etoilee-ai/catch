import type { Page } from "@playwright/test";
import { continueHere } from "../e2e-engine/support/chat.ts";
import type { Shot } from "./screen-capture.ts";
import { openStreamingConversation } from "./screen-navigation.ts";

/** The design sample, read by the real engine. */
export const server = "design";

/** The streaming task as Codex recorded it, with its commands and the test run that failed. */
const failedRun = (page: Page) => page.locator("details.message-tool[data-failed]").first();
const open = async (page: Page) => {
  await openStreamingConversation(page);
  await page.getByRole("radio", { name: "精简", exact: true }).waitFor();
  await failedRun(page).waitFor();
};
const connect = async (page: Page) => {
  await open(page);
  await continueHere(page);
  await failedRun(page).waitFor();
};
const commands = async (page: Page) => {
  await connect(page);
  const failed = failedRun(page);
  await failed.getByText("原始调用", { exact: true }).click();
  await failed.getByText("npm test", { exact: false }).last().waitFor();
};
export const shots: Shot[] = [
  { file: "extra-conversation-readable-history.png", act: open },
  { file: "extra-conversation-readable-connected.png", act: connect },
  {
    file: "extra-conversation-readable-work.png",
    light: true,
    act: async (page) => {
      await connect(page);
      await page.locator("details.tool-run > summary").first().click();
      await page.locator("details.tool-run[open]").waitFor();
    },
  },
  { file: "extra-conversation-readable-invocation.png", light: true, act: commands },
];
