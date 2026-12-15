import type { Page } from "@playwright/test";
import type { Shot } from "./screen-capture.ts";
import { failBusy, hold } from "./screen-prepare.ts";

async function openProject(page: Page) {
  await page
    .getByRole("navigation", { name: "页面" })
    .getByRole("button", { name: "research", exact: true })
    .click();
}

async function openReader(page: Page) {
  await openProject(page);
  await page.getByRole("button", { name: "阅读会话库" }).click();
  await page.locator(".library-leaf").first().click();
  await page.locator(".library-prose:not(:empty)").waitFor();
}

async function copyProject(page: Page) {
  await openReader(page);
  await page.getByRole("button", { name: "项目会话文件操作" }).click();
  await page.getByRole("menuitem", { name: "复制项目上下文" }).click();
}

export const server = "design";
export const shots: Shot[] = [
  {
    file: "extra-project-library-entry.png",
    light: true,
    start: "markdown-library",
    act: async (page) => {
      await openProject(page);
      await page.getByRole("button", { name: "阅读会话库" }).hover();
      await page.getByRole("tooltip").waitFor();
    },
  },
  {
    file: "extra-project-library-actions.png",
    light: true,
    start: "markdown-library",
    act: async (page) => {
      await openReader(page);
      await page.getByRole("button", { name: "项目会话文件操作" }).click();
    },
  },
  {
    file: "extra-project-library-copy-pending.png",
    start: "markdown-library",
    prepare: hold("projectContext"),
    act: async (page) => {
      await copyProject(page);
      await page.getByRole("button", { name: "项目会话文件操作" }).locator(".spinner").waitFor();
    },
  },
  {
    file: "extra-project-library-copy-failed.png",
    start: "markdown-library",
    prepare: failBusy("projectContext"),
    act: async (page) => {
      await copyProject(page);
      await page.locator(".copy-context-feedback[role=alert]").waitFor();
    },
  },
  {
    file: "extra-project-library-copy-success.png",
    start: "markdown-library",
    setup: async (page) => {
      await page.addInitScript(() => {
        Object.assign(globalThis, { catchNativeStandIn: { copyText: async () => {} } });
      });
    },
    act: async (page) => {
      await copyProject(page);
      await page.locator(".copy-context-feedback[role=status]").waitFor();
    },
  },
  ...(["pending", "failed"] as const).map((state): Shot => ({
    file: `extra-project-library-folder-${state}.png`,
    start: "markdown-library",
    setup: async (page) => {
      await page.addInitScript((result) => {
        Object.assign(globalThis, {
          catchNativeStandIn: {
            openMarkdown: async () => {
              if (result === "pending") await new Promise(() => {});
              else throw { kind: "failed", message: "folder permission denied", retryable: true };
            },
          },
        });
      }, state);
    },
    act: async (page) => {
      await openReader(page);
      await page.getByRole("button", { name: "项目会话文件操作" }).click();
      await page.getByRole("menuitem", { name: "打开会话文件夹" }).click();
      if (state === "pending")
        await page.getByRole("button", { name: "项目会话文件操作" }).locator(".spinner").waitFor();
      else await page.locator(".library-project-feedback [role=alert]").waitFor();
    },
  })),
];
