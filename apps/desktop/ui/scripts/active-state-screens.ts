import type { Page } from "@playwright/test";
import type { Shot } from "./screen-capture.ts";

export const server = "design";

async function openConversation(page: Page) {
  await page.setViewportSize({ width: 1118, height: 728 });
  await page.getByRole("button", { name: "catch-playground", exact: true }).click();
  const current = page.getByRole("button", { name: /^把 Codex 适配器改成流式读取/ });
  await current.click();
  await page.getByRole("radio", { name: "精简" }).waitFor();
  return current;
}

export const shots: Shot[] = [
  {
    file: "extra-current-hover.png",
    light: true,
    act: async (page) => {
      const current = await openConversation(page);
      await current.hover();
    },
  },
  {
    file: "extra-handoff-focus.png",
    light: true,
    act: async (page) => {
      await openConversation(page);
      await page.getByRole("button", { name: "换个 Agent 接着做或复制上下文" }).click();
      await page.getByRole("menuitem", { name: "换个 Agent 接着做" }).click();
      await page.getByLabel("给新 Agent 的指令（选填）").click();
    },
  },
  {
    file: "extra-global-search-focus.png",
    light: true,
    act: async (page) => {
      await page.getByRole("button", { name: "搜索", exact: true }).click();
      await page.getByRole("searchbox").fill("Codex");
      await page.locator(".search-list button").first().waitFor();
    },
  },
];
