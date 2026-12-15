import { appendFile } from "node:fs/promises";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import type { Shot } from "./screen-capture.ts";
import { hold } from "./screen-prepare.ts";
import { codexSessions, openStreamingConversation, streamingAgent } from "../e2e-engine/design/sample.ts";

async function openReader(page: Page) {
  await page
    .getByRole("navigation", { name: "页面" })
    .getByRole("button", { name: "research", exact: true })
    .click();
  await page.getByRole("button", { name: "阅读会话库" }).click();
}

export const server = "design";
export const shots: Shot[] = [
  {
    file: "extra-reader-new-content.png",
    light: true,
    start: "markdown-library",
    act: async (page, engine) => {
      await openStreamingConversation(page);
      await page.getByRole("button", { name: "阅读会话库" }).click();
      await page.setViewportSize({ width: 1280, height: 450 });
      const prose = page.locator(".library-prose");
      await prose.locator(".library-author").first().waitFor();
      await prose.evaluate((element) => {
        const viewport = element as unknown as { scrollTop: number; dispatchEvent: (event: Event) => void };
        viewport.scrollTop = 0;
        viewport.dispatchEvent(new Event("scroll"));
      });
      const root = (await engine.call("markdownLibrary")) as string;
      const [, path] = (await engine.call("libraryConversation", {
        agent: streamingAgent,
        sessionId: codexSessions.streaming,
      })) as [string, string];
      const body = (await engine.call("libraryBody", { relative: path })) as string;
      const line = body.trim().split("\n").at(-1)!;
      await appendFile(join(root, path), "\n\n" + line + "\n");
      await page.getByRole("button", { name: "查看新增内容", exact: true }).waitFor();
    },
  },
  {
    file: "extra-reader-unselected.png",
    light: true,
    start: "markdown-library",
    act: async (page) => {
      await openReader(page);
      await page.locator(".library-leaf").first().waitFor();
    },
  },
  {
    file: "extra-reader-no-matches.png",
    light: true,
    start: "markdown-library",
    act: async (page) => {
      await openReader(page);
      await page.locator(".library-leaf").first().waitFor();
      await page.getByRole("textbox", { name: "筛选标题或文件名" }).fill("133");
      await page.locator(".library-no-matches").waitFor();
    },
  },
  {
    file: "extra-reader-list-loading.png",
    light: true,
    start: "markdown-library",
    prepare: hold("libraryFolders"),
    act: async (page) => {
      await openReader(page);
      await page.locator(".library-tree").waitFor();
    },
  },
  {
    file: "extra-reader-list-failed.png",
    light: true,
    start: "markdown-library",
    prepare: (engine) =>
      engine.control({
        method: "libraryFolders",
        error: { kind: "failed", message: "Permission denied (os error 13)", retryable: true },
      }),
    act: async (page) => {
      await openReader(page);
      await page.locator(".library-tree [role='alert']").waitFor();
    },
  },
  {
    file: "extra-reader-refresh-failed.png",
    light: true,
    start: "markdown-library",
    act: async (page, engine) => {
      await openReader(page);
      await page.locator(".library-leaf").first().click();
      await page.locator(".library-prose .library-author").first().waitFor();
      await engine.control({
        method: "libraryBody",
        error: { kind: "failed", message: "Permission denied (os error 13)", retryable: true },
      });
      await page.locator(".library-reading-pane [role='alert']").waitFor();
      await page.mouse.move(1100, 760);
    },
  },
];
