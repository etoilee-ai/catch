import type { Page } from "@playwright/test";

import { designNow, type DevServerClient, type Faults } from "../e2e-engine/dev-server.ts";
import { codexFiles, isolatedCodex } from "../e2e-engine/design/sample.ts";
import type { Shot } from "./screen-capture.ts";
import { openPage, openSearch, openSourceSettings } from "./screen-navigation.ts";

/** The design sample on the real engine; its server's faults make each failure (`faults`). */
export const server = "design";

const failure = (page: Page) => page.getByText("暂时无法同步会话", { exact: true }).first().waitFor();
const blockedSync: Faults = { sync: "blocked" };

function blocked(file: string, act?: Shot["act"]): Shot {
  return {
    file,
    faults: blockedSync,
    act: async (page, engine) => {
      await act?.(page, engine);
      await failure(page);
    },
  };
}

/**
 * A sync that failed after the pages read: the engine fails its sync once the page is open, so
 * what was read stays on screen with the failure beside it.
 */
const failSync = (engine: DevServerClient) => engine.setFaults(blockedSync);

/** The day after the design's, which the sample holds no conversation of, so home says none today. */
const dayAfter = (page: Page) => page.clock.setFixedTime(new Date(designNow.getTime() + 24 * 60 * 60 * 1000));

/** Home counts today's conversations, then the sync fails and the icon beside the count offers why. */
const countedThenFail = async (page: Page, engine: DevServerClient) => {
  await page.getByRole("heading", { name: /^今天在 \d+ 个项目里有 \d+ 个对话$/ }).waitFor();
  await failSync(engine);
  return page.getByRole("button", { name: "同步没有完成，查看原因" });
};

/** Home says none today, then the sync fails and the icon beside the headline offers why. */
const noneTodayThenFail = async (page: Page, engine: DevServerClient) => {
  await page.getByRole("heading", { name: "今天还没有对话" }).waitFor();
  await failSync(engine);
  return page.getByRole("button", { name: "同步没有完成，查看原因" });
};

export const shots: Shot[] = [
  {
    file: "extra-settings-quarantined.png",
    faults: isolatedCodex,
    act: async (page) => {
      await openSourceSettings(page);
      await page.getByRole("button", { name: "2 个记录读不了 ›" }).click();
      await page.getByRole("region", { name: "Codex · 2 个记录读不了" }).waitFor();
    },
  },
  {
    file: "extra-home-unreadable-notice.png",
    faults: isolatedCodex,
    act: async (page) => {
      await page.getByText("Codex 有 2 处读不了，已读到的会话照常显示。", { exact: true }).waitFor();
    },
  },
  {
    file: "extra-settings-permission-denied.png",
    faults: { unreadable: [codexFiles.nginx, codexFiles.timezone] },
    act: async (page) => {
      await page.getByRole("button", { name: "查看", exact: true }).click();
      await page.getByRole("region", { name: "Codex · 2 个记录读不了" }).getByText("查看授权步骤").click();
    },
  },
  {
    file: "extra-project-sync-failed.png",
    light: true,
    act: async (page, engine) => {
      await openPage("catch-playground")(page);
      await page.getByRole("heading", { name: "catch-playground", exact: true }).waitFor();
      await failSync(engine);
      await page.getByText("同步未完成", { exact: true }).waitFor();
    },
  },
  {
    file: "extra-settings-sync-failed.png",
    light: true,
    act: async (page, engine) => {
      await failSync(engine);
      await page.getByRole("button", { name: /读取 \d+ 个 Agent，上次同步没有完成/ }).click();
      await failure(page);
    },
  },
  { ...blocked("extra-home-sync-blocked.png"), light: true },
  {
    file: "extra-home-sync-failed-none-today.png",
    light: true,
    setup: dayAfter,
    act: async (page, engine) => {
      await (await noneTodayThenFail(page, engine)).waitFor();
    },
  },
  {
    file: "extra-home-sync-failed-none-today-open.png",
    light: true,
    setup: dayAfter,
    act: async (page, engine) => {
      await (await noneTodayThenFail(page, engine)).click();
      // Off the icon, whose hint would cover the failure it opened.
      await page.mouse.move(1000, 700);
      await page.getByText("no such table: idx.prompt_choice_alias", { exact: true }).waitFor();
    },
  },
  {
    file: "extra-home-sync-failed-today.png",
    light: true,
    act: async (page, engine) => {
      await (await countedThenFail(page, engine)).waitFor();
    },
  },
  {
    file: "extra-home-sync-failed-today-open.png",
    light: true,
    act: async (page, engine) => {
      await (await countedThenFail(page, engine)).click();
      // Off the icon, whose hint would cover the failure it opened.
      await page.mouse.move(1000, 700);
      await page.getByText("no such table: idx.prompt_choice_alias", { exact: true }).waitFor();
    },
  },
  {
    file: "extra-home-sync-stalled.png",
    light: true,
    faults: { stall: "read" },
    act: async (page) => {
      await page.getByText(/^同步卡在/).waitFor();
    },
  },
  {
    file: "extra-home-sync-disk-full.png",
    faults: { sync: "disk_full" },
    act: async (page) => {
      await page
        .getByText(/存放 Catch 数据的磁盘已满/)
        .first()
        .waitFor();
    },
  },
  {
    file: "extra-home-watch-paused.png",
    faults: { watch: "start" },
    act: async (page) => {
      await page.locator(".sync-notice .details-toggle").click();
    },
  },
  {
    file: "extra-home-watch-path-paused.png",
    faults: { watch: "path" },
    act: async (page) => {
      await page.locator(".sync-notice .details-toggle").click();
    },
  },
  blocked("extra-all-projects-sync-blocked.png", openPage("全部项目")),
  blocked("extra-artifacts-sync-blocked.png", openPage("资料")),
  blocked("extra-prompts-sync-blocked.png", openPage("我的提示词")),
  blocked("extra-search-sync-blocked.png", async (page) => {
    await openSearch(page);
    await page.getByRole("main").getByRole("searchbox").fill("Codex");
  }),
  { ...blocked("extra-first-run-sync-blocked.png"), start: "first-run" },
  {
    file: "extra-home-sync-restore.png",
    faults: { sync: "damaged" },
    act: async (page) => {
      await page.getByRole("button", { name: "回退到备份" }).waitFor();
    },
  },
  {
    file: "extra-home-sync-repair.png",
    light: true,
    faults: { sync: "repair" },
    act: async (page) => {
      await page.getByRole("list", { name: "会移除的对话" }).waitFor();
    },
  },
];
