import type { Page } from "@playwright/test";
import type { Shot } from "./screen-capture.ts";
import { openLibrarySettings, openStreamingConversation } from "./screen-navigation.ts";

async function openEntry(page: Page, source: string) {
  if (source === "settings") {
    await openLibrarySettings(page);
  } else if (source !== "home") {
    await page
      .getByRole("navigation", { name: "页面" })
      .getByRole("button", {
        name: source === "projects" ? "全部项目" : "research",
        exact: true,
      })
      .click();
  }
  const label = source === "home" ? "阅读今天的对话" : "阅读会话库";
  await page.getByRole("button", { name: label, exact: true }).hover();
  await page.getByRole("tooltip").filter({ hasText: label }).waitFor();
}

export const server = "design";
export const shots: Shot[] = [
  ...["narrow", "focus", "list"].map((layout): Shot => ({
    file: `extra-library-entry-conversation-${layout}.png`,
    light: true,
    start: "markdown-library",
    act: async (page) => {
      await openStreamingConversation(page);
      if (layout === "focus") await page.getByRole("button", { name: "专注对话", exact: true }).click();
      else {
        await page.setViewportSize({ width: 600, height: 800 });
        if (layout === "list") await page.getByRole("button", { name: "会话列表", exact: true }).click();
      }
      await page.getByRole("button", { name: "阅读会话库", exact: true }).hover();
      await page.getByRole("tooltip").filter({ hasText: "阅读会话库" }).waitFor();
    },
  })),
  ...["home", "projects", "project", "settings"].map((source): Shot => ({
    file: `extra-library-entry-${source}.png`,
    light: true,
    start: "markdown-library",
    act: (page) => openEntry(page, source),
  })),
  ...["home", "projects", "settings"].map((source): Shot => ({
    file: `extra-library-entry-${source}-narrow.png`,
    start: "markdown-library",
    act: async (page) => {
      await page.setViewportSize({ width: 600, height: 800 });
      await openEntry(page, source);
    },
  })),
  {
    file: "extra-library-entry-global-current.png",
    light: true,
    start: "markdown-library",
    act: async (page) => {
      await openStreamingConversation(page);
      await page.getByRole("button", { name: "阅读会话库" }).click();
      await page.locator(".library-leaf[aria-current]").waitFor();
      await page.locator(".library-author").first().waitFor();
    },
  },
  {
    file: "extra-library-entry-saved-path-hover.png",
    light: true,
    start: "markdown-library",
    act: async (page) => {
      await openEntry(page, "settings");
      await page.locator(".markdown-location-path").hover({ position: { x: 2, y: 2 } });
    },
  },
];
