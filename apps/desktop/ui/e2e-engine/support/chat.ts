// Steps of a conversation reopened on catch-fake-acp-agent, whose replies depend on the words of
// each prompt (apps/dev-server/src/bin/catch-fake-acp-agent.rs).
import { expect, type Page } from "@playwright/test";

export const composer = (page: Page) => page.getByRole("textbox", { name: "给 Agent 的消息" });

/** Connects to the open conversation's agent, which reopens it where it was recorded. */
export async function continueHere(page: Page) {
  await page.getByRole("button", { name: "接着做", exact: true }).click();
  await expect(composer(page)).toBeEditable();
}

export async function send(page: Page, text: string) {
  await composer(page).fill(text);
  await page.getByRole("button", { name: "发送", exact: true }).click();
}

/** Opens the conversation whose title `title` matches from every project's list. */
export async function openFromAllProjects(page: Page, title: RegExp) {
  await page.getByRole("button", { name: "全部项目", exact: true }).click();
  await page.getByRole("button", { name: title }).click();
}

/** Opens the conversation `title` matches, connects to its agent and sends it `prompt`. */
export async function promptConversation(page: Page, title: RegExp, prompt: string) {
  await openFromAllProjects(page, title);
  await continueHere(page);
  await send(page, prompt);
}
