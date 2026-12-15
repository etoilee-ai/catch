import type { Page } from "@playwright/test";
import { focusWithKeyboard } from "../e2e-engine/keyboard-focus.ts";
import type { Shot } from "./screen-capture.ts";

export const server = "design";

async function openMessages(page: Page) {
  await page.getByRole("button", { name: /^(全部项目|All projects)$/, exact: true }).click();
  await page.getByRole("button", { name: /^把 Codex 适配器改成流式读取/ }).click();
  await page.locator(".message-time").first().waitFor();
}

const clock = (iso: string) => async (page: Page) => page.clock.setFixedTime(new Date(iso));

export const shots: Shot[] = [
  { file: "extra-message-time-today.png", light: true, act: openMessages },
  {
    file: "extra-message-time-yesterday.png",
    light: true,
    setup: clock("2026-11-18T16:38:00+08:00"),
    act: openMessages,
  },
  {
    file: "extra-message-time-older.png",
    setup: clock("2026-11-20T16:38:00+08:00"),
    act: openMessages,
  },
  {
    file: "extra-message-time-year-en.png",
    locale: "en-US",
    setup: clock("2027-01-01T16:38:00+08:00"),
    act: openMessages,
  },
  {
    file: "extra-message-time-tooltip.png",
    light: true,
    act: async (page) => {
      await openMessages(page);
      await page.locator(".message-time").first().hover();
    },
  },
  {
    file: "extra-message-time-focus.png",
    act: async (page) => {
      await openMessages(page);
      await page.locator(".message-time").first().focus();
      await page.locator(".message-time").first().press("Shift+Tab");
      await page.keyboard.press("Tab");
      await page.locator(".message-time").first().hover();
      await page.mouse.move(0, 0);
    },
  },
  {
    file: "extra-message-time-dismissed.png",
    act: async (page) => {
      await openMessages(page);
      await page.locator(".message-time").first().focus();
      await page.locator(".message-time").first().press("Shift+Tab");
      await page.keyboard.press("Tab");
      await page.locator(".message-time").first().press("Escape");
    },
  },
  {
    file: "extra-message-time-pointer-blur.png",
    act: async (page) => {
      await openMessages(page);
      const time = page.locator(".message-time").first();
      await time.focus();
      await time.press("Shift+Tab");
      await page.keyboard.press("Tab");
      await time.click();
      await page.mouse.move(0, 0);
    },
  },
  {
    file: "extra-message-time-hover-dismissed.png",
    act: async (page) => {
      await openMessages(page);
      await page.locator(".message-time").first().hover();
      await page.keyboard.press("Escape");
    },
  },
  {
    file: "extra-message-time-held-escape.png",
    act: async (page) => {
      await openMessages(page);
      await page.locator(".message-time").first().hover();
      await page.keyboard.down("Escape");
      await page.mouse.move(0, 0);
      await page.keyboard.down("Escape");
      await page.keyboard.up("Escape");
    },
  },
  {
    file: "extra-message-time-search-escape.png",
    act: async (page) => {
      await page.getByRole("button", { name: "全部项目", exact: true }).click();
      const search = page.getByRole("searchbox");
      await search.fill("流式读取");
      await page.getByRole("button", { name: /^把 Codex 适配器改成流式读取/ }).click();
      await search.focus();
      await page.locator(".message-time").first().hover();
      await page.keyboard.press("Escape");
    },
  },
  {
    file: "extra-message-time-focus-priority.png",
    act: async (page) => {
      await openMessages(page);
      await page.locator(".message-time").first().hover();
      const second = page.locator(".message-time").nth(1);
      await second.focus();
      await second.press("Shift+Tab");
      await page.keyboard.press("Tab");
      await page.keyboard.press("Escape");
    },
  },
  {
    file: "extra-message-time-held-search.png",
    act: async (page) => {
      await page.getByRole("button", { name: "全部项目", exact: true }).click();
      const search = page.getByRole("searchbox");
      await search.fill("流式读取");
      await page.getByRole("button", { name: /^把 Codex 适配器改成流式读取/ }).click();
      await page.locator(".message-time").first().hover();
      await page.keyboard.down("Escape");
      await search.focus();
      await page.keyboard.down("Escape");
      await page.keyboard.up("Escape");
    },
  },
  {
    file: "extra-message-time-held-scroll.png",
    server: "content",
    act: async (page) => {
      await page.getByRole("button", { name: "全部项目", exact: true }).click();
      await page.getByRole("button", { name: /^长对话里的方案/ }).click();
      await page.getByRole("radio", { name: "完整", exact: true }).click();
      const transcript = page.locator(".transcript");
      const message = transcript.locator(".message").filter({ hasText: "第 23 轮改好了。" }).last();
      await message.locator(".message-time").hover();
      await page.keyboard.down("Escape");
      if (await transcript.count()) {
        await transcript.hover();
        await page.mouse.wheel(0, -100000);
        await message.waitFor({ state: "detached" });
      }
      await page.keyboard.down("Escape");
      await page.keyboard.up("Escape");
    },
  },
  {
    file: "extra-message-time-narrow-en.png",
    locale: "en-US",
    setup: clock("2027-01-01T16:38:00+08:00"),
    act: async (page) => {
      await page.setViewportSize({ width: 900, height: 800 });
      await openMessages(page);
    },
  },
  {
    file: "extra-message-search-yesterday.png",
    light: true,
    setup: clock("2026-11-18T16:38:00+08:00"),
    act: async (page) => {
      await page.getByRole("button", { name: "搜索", exact: true }).click();
      await page.getByRole("searchbox").fill("流式读取");
      await page.getByRole("list", { name: "你说过的话", exact: true }).waitFor();
    },
  },
];

shots.push(
  {
    file: "extra-message-time-details.png",
    light: true,
    act: async (page) => {
      await openMessages(page);
      await page.getByRole("img", { name: "会话时间和消息数" }).hover();
    },
  },
  {
    file: "extra-message-time-clock-focus.png",
    light: true,
    act: async (page) => {
      await openMessages(page);
      await focusWithKeyboard(page.getByRole("img", { name: "会话时间和消息数" }));
    },
  },
  {
    file: "extra-message-time-details-narrow-en.png",
    locale: "en-US",
    act: async (page) => {
      await page.setViewportSize({ width: 900, height: 800 });
      await openMessages(page);
      await page.getByRole("img", { name: "Conversation time and message count" }).hover();
    },
  },
);

shots.push(
  {
    file: "extra-message-time-project.png",
    light: true,
    act: async (page) => {
      await page.getByRole("button", { name: "catch-playground", exact: true }).click();
      await page.getByRole("button", { name: /^把 Codex 适配器改成流式读取/ }).click();
      await page.locator(".transcript").hover();
      await page.mouse.wheel(0, -100000);
      await page.locator(".message-day").first().waitFor({ state: "visible" });
    },
  },
  {
    file: "extra-message-time-split-en.png",
    locale: "en-US",
    act: async (page) => {
      await page.setViewportSize({ width: 1100, height: 720 });
      await page.getByRole("button", { name: "catch-playground", exact: true }).click();
      await page.getByRole("button", { name: /^把 Codex 适配器改成流式读取/ }).click();
      await page.getByRole("img", { name: "Conversation time and message count" }).hover();
    },
  },
);
