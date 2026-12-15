import { rm } from "node:fs/promises";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import { diagnosticsCopyStandIn } from "../e2e-engine/design/diagnostics-copy-native.ts";
import { designNow } from "../e2e-engine/dev-server.ts";
import type { Shot } from "./screen-capture.ts";
import { failBusy, hold } from "./screen-prepare.ts";

export const server = "design";
async function enter(page: Page, english = false) {
  await page
    .getByRole("button", { name: english ? "Read today's conversations" : "阅读今天的对话", exact: true })
    .click();
}

export const shots: Shot[] = [
  {
    file: "extra-home-today-entry.png",
    light: true,
    start: "markdown-library",
    act: async (page) => {
      await page.getByRole("button", { name: "阅读今天的对话", exact: true }).hover();
      await page.getByRole("tooltip").filter({ hasText: "阅读今天的对话" }).waitFor();
    },
  },
  ...["list", "body", "menu", "file-menu", "all"].map((state): Shot => ({
    file: `extra-today-library-${state}.png`,
    light: true,
    start: "markdown-library",
    act: async (page) => {
      await enter(page);
      await page.locator(".library-leaf").first().waitFor();
      if (state === "body" || state === "file-menu") {
        await page.locator(".library-leaf").first().click();
        await page.locator(".library-author").first().waitFor();
      }
      if (state === "menu" || state === "file-menu")
        await page.getByRole("button", { name: "今日会话操作", exact: true }).click();
      if (state === "all") {
        await page.getByRole("button", { name: "查看全部会话", exact: true }).click();
        await page.getByRole("button", { name: "只看今天", exact: true }).waitFor();
        await page.locator(".library-folder").first().waitFor();
      }
    },
  })),
  ...["pending", "failed"].map((state): Shot => ({
    file: `extra-today-library-${state}.png`,
    start: "markdown-library",
    prepare: state === "pending" ? hold("libraryToday") : failBusy("libraryToday"),
    act: async (page) => {
      await enter(page);
      if (state === "pending") await page.getByRole("list", { name: "正在读取文件列表" }).waitFor();
      else await page.getByRole("button", { name: "重试", exact: true }).waitFor();
    },
  })),
  ...(["pending", "failed", "ready"] as const).map((state): Shot => ({
    file: `extra-today-library-copy-${state}.png`,
    light: true,
    start: "markdown-library",
    setup: (page) => diagnosticsCopyStandIn(page, state),
    act: async (page) => {
      await enter(page);
      await page.getByRole("button", { name: "今日会话操作", exact: true }).click();
      await page.getByRole("menuitem", { name: "复制今天的对话清单", exact: true }).click();
      if (state === "pending") await page.locator(".library-project-actions .spinner").waitFor();
      else await page.locator(".copy-context-feedback").waitFor();
    },
  })),
  {
    file: "extra-today-library-empty.png",
    light: true,
    start: "markdown-library",
    prepare: async (engine) => {
      await engine.call("setMarkdownGeneration", { enabled: false });
      const root = (await engine.call("markdownLibrary")) as string;
      const groups = (await engine.call("libraryToday", {
        since: new Date("2026-11-17T00:00:00+08:00").getTime(),
      })) as [string, string[]][];
      for (const [folder, names] of groups) for (const name of names) await rm(join(root, folder, name));
    },
    act: async (page) => {
      await enter(page);
      await page.getByText("今天还没有可阅读的会话文件", { exact: true }).waitFor();
    },
  },
  {
    file: "extra-home-today-quiet.png",
    light: true,
    start: "markdown-library",
    act: async (page) => {
      await page.clock.setFixedTime(new Date(designNow.getTime() + 86_400_000));
      await page.evaluate(() => {
        const browser = globalThis as unknown as { dispatchEvent(event: Event): void };
        browser.dispatchEvent(new Event("focus"));
      });
      await page.getByText("今天还没有对话", { exact: true }).waitFor();
    },
  },
  {
    file: "extra-today-library-narrow-english.png",
    light: true,
    locale: "en-US",
    start: "markdown-library",
    act: async (page) => {
      await page.setViewportSize({ width: 600, height: 800 });
      await enter(page, true);
      await page.locator(".library-leaf").first().click();
      await page.locator(".library-author").first().waitFor();
      await page.getByRole("button", { name: "Today's conversation actions", exact: true }).click();
    },
  },
];
