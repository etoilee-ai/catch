// Shared steps for the live chat flows on the real catch-chat: each conversation is reopened on
// catch-fake-acp-agent, whose replies depend on the words of each prompt (tests, wait, crash).
import type { Page } from "@playwright/test";

export const port = process.env.CATCH_ENGINE_HOME_PORT ?? "4181";
/** The Claude Code conversation whose working directory the server made. */
export const claudeTitle = "Example session name";

/** Opens a conversation from search: `query` finds it in the result list `list`, `row` names it. */
async function find(page: Page, query: string, list: string, row: RegExp) {
  if (page.url() === "about:blank") await page.goto("/");
  await page.getByRole("button", { name: "搜索", exact: true }).click();
  await page.getByRole("searchbox").fill(query);
  await page.getByRole("list", { name: list, exact: true }).getByRole("button", { name: row }).click();
}

export const openClaude = (page: Page) => find(page, "Example", "对话", new RegExp(claudeTitle));

/** Opens the Codex conversation by words the user said in it. */
export const openCodex = (page: Page) =>
  find(page, "apply_patch", "你说过的话", /delete src\/sub\.py with apply_patch/);

/** Opens the Claude Code conversation and connects to its agent. */
export async function connectClaude(page: Page) {
  await openClaude(page);
  await continueHere(page);
}

/** Opens the Codex conversation and connects to its agent, which takes text into a running turn. */
export async function connectCodex(page: Page) {
  await openCodex(page);
  await continueHere(page);
}

export { composer, continueHere, send } from "../support/chat";
import { continueHere } from "../support/chat";

export const transcript = (page: Page) => page.getByRole("group", { name: "对话记录" });
export const attention = (page: Page) => page.getByRole("region", { name: /^要处理（/ });
