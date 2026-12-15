import type { Page } from "@playwright/test";
import { designNow, type DevServerClient } from "../e2e-engine/dev-server.ts";
import type { Shot } from "./screen-capture.ts";
import { openStreamingConversation } from "./screen-navigation.ts";

export const server = "design";

async function waiting(page: Page, engine: DevServerClient, library: boolean, early: boolean) {
  if (library) {
    await openStreamingConversation(page);
    await page.getByRole("button", { name: "阅读会话库" }).click();
    await page.locator(".library-author").first().waitFor();
    await page.locator(".library-leaf:not([aria-current])").first().waitFor();
  } else {
    await page.getByRole("button", { name: "全部项目", exact: true }).click();
    await page.getByRole("button", { name: /^把 Codex 适配器改成流式读取/ }).waitFor();
  }
  await engine.control({ method: library ? "libraryBody" : "chatHistory", hold: true });
  await page.clock.install({ time: designNow });
  await page.clock.pauseAt(new Date(designNow.getTime() + 1000));
  if (library) await page.locator(".library-leaf:not([aria-current])").first().click();
  else await page.getByRole("button", { name: /^把 Codex 适配器改成流式读取/ }).click();
  const skeleton = page.locator(library ? ".library-prose .skeleton" : ".transcript-skeleton");
  await skeleton.waitFor({ state: "attached" });
  await page.clock.runFor(early ? 299 : 300);
}

export const shots: Shot[] = [false, true].flatMap((library) =>
  [true, false].map((early) => ({
    file: `extra-${library ? "library-document" : "project-conversation"}-${early ? "before" : "after"}-skeleton-delay.png`,
    start: "markdown-library" as const,
    light: true,
    setup: async (page: Page) => page.clock.resume(),
    act: (page: Page, engine: DevServerClient) => waiting(page, engine, library, early),
  })),
);
