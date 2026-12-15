import { unlink } from "node:fs/promises";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import type { DevServerClient } from "../e2e-engine/dev-server.ts";
import { codexSessions, streamingAgent } from "../e2e-engine/design/sample.ts";
import { countEngineReads, settled } from "../e2e-engine/support/settle.ts";
import type { Shot } from "./screen-capture.ts";
import { hold } from "./screen-prepare.ts";

async function openCurrent(page: Page) {
  await page
    .getByRole("navigation", { name: "页面" })
    .getByRole("button", { name: "catch-playground", exact: true })
    .click();
  await page.getByRole("button", { name: /^把 Codex 适配器改成流式读取/ }).click();
  await settled(page);
  await page.getByRole("button", { name: "阅读会话库" }).click();
}

async function removeCurrent(server: DevServerClient) {
  await server.call("setMarkdownGeneration", { enabled: false });
  const root = (await server.call("markdownLibrary")) as string;
  const [, relative] = (await server.call("libraryConversation", {
    agent: streamingAgent,
    sessionId: codexSessions.streaming,
  })) as [string, string];
  await unlink(join(root, relative));
}

export const server = "design";
export const shots: Shot[] = [
  {
    file: "extra-project-current-library-reader.png",
    light: true,
    start: "markdown-library",
    setup: async (page) => countEngineReads(page),
    act: async (page) => {
      await openCurrent(page);
      await page.locator(".library-leaf[aria-current]").waitFor();
      await page.locator(".library-prose h1").first().waitFor();
    },
  },
  {
    file: "extra-project-current-library-opening.png",
    start: "markdown-library",
    prepare: hold("libraryConversation"),
    setup: async (page) => countEngineReads(page),
    act: async (page) => {
      await openCurrent(page);
      await page.getByRole("button", { name: "阅读会话库" }).locator(".spinner").waitFor();
    },
  },
  {
    file: "extra-project-current-library-unavailable.png",
    light: true,
    start: "markdown-library",
    prepare: removeCurrent,
    setup: async (page) => countEngineReads(page),
    act: async (page) => {
      await openCurrent(page);
      await page.getByText(/没能读取当前会话的 Markdown 文件/).waitFor();
    },
  },
  {
    file: "extra-project-current-library-unavailable-narrow.png",
    start: "markdown-library",
    prepare: removeCurrent,
    setup: async (page) => countEngineReads(page),
    act: async (page) => {
      await openCurrent(page);
      await page.setViewportSize({ width: 600, height: 800 });
      await page.getByText(/没能读取当前会话的 Markdown 文件/).waitFor();
    },
  },
];
