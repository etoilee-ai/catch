import type { Locator, Page } from "@playwright/test";

import { openStreamingConversation } from "../e2e-engine/design/sample.ts";
import { updateStandIn } from "../e2e-engine/design/native-stand-in.ts";
import { continueHere, promptConversation, send } from "../e2e-engine/support/chat.ts";
import type { Shot } from "./screen-capture.ts";
import { openPage, homeTitle } from "./screen-navigation.ts";

/** The design sample, read by the real engine; 要处理 lists live turns of its scripted agent. */
export const server = "design";

/**
 * 要处理 with a turn waiting for approval, a finished one and one still going: the scripted agent
 * asks before running tests, replies to anything else and works on until cancelled when told to wait.
 */
async function liveTurns(page: Page) {
  await openStreamingConversation(page);
  await continueHere(page);
  await send(page, "run the tests");
  await page.getByRole("region", { name: "需要你的授权" }).waitFor();
  // Left before its reply ends, the turn finishes unseen.
  await promptConversation(page, /^资料列表按天分组/, "资料列表按天分组好了吗？");
  await promptConversation(page, /^登录页只留 Google 登录/, "wait");
  await page.getByText("Working on it…").waitFor();
  await openPage("首页")(page);
  await page
    .getByRole("list", { name: /^要处理/ })
    .getByRole("listitem")
    .nth(2)
    .waitFor();
}

/** Waits until `row` stays where it is for `frames` animation frames running, the rows above it read. */
const keepsItsPlace = (row: Locator, frames = 30) =>
  row.evaluate(
    // Scripts compile without the DOM's types; the page runs this as it is.
    (element: { getBoundingClientRect(): { top: number; height: number } }, needed) =>
      new Promise<void>((resolve) => {
        const window = globalThis as unknown as {
          requestAnimationFrame(callback: () => void): void;
        };
        let last = "";
        let still = 0;
        const check = () => {
          const { top, height } = element.getBoundingClientRect();
          still = `${top} ${height}` === last ? still + 1 : 0;
          last = `${top} ${height}`;
          if (still >= needed) resolve();
          else window.requestAnimationFrame(check);
        };
        window.requestAnimationFrame(check);
      }),
    frames,
  );

export const shots: Shot[] = [
  {
    file: "home.png",
    light: true,
    act: async (page) => {
      await homeTitle(page);
      await page.locator(".home-range-summary").waitFor();
    },
  },
  {
    file: "extra-home-weeks.png",
    light: true,
    act: async (page) => {
      await page.getByRole("radio", { name: "近 12 周" }).click();
      await page.getByText(/^近 12 周 · /).waitFor();
      // The capture context is shared with later scenes.
      await page.evaluate(() => localStorage.removeItem("catch.home-range"));
    },
  },
  {
    file: "extra-home-scroll-bottom.png",
    light: true,
    act: async (page) => {
      await liveTurns(page);
      await page.setViewportSize({ width: 1024, height: 480 });
      await homeTitle(page);
      // The last project's row, below 要处理, once the live turns' reads settled the rows above.
      const last = page.getByRole("main").getByRole("button", { name: /^未归类/ });
      await keepsItsPlace(last);
      await last.scrollIntoViewIfNeeded();
    },
  },
  {
    file: "extra-sidebar-project-scroll.png",
    light: true,
    act: async (page) => {
      await page.setViewportSize({ width: 1280, height: 480 });
      await openPage("我的提示词")(page);
      const projects = page.getByRole("list", { name: "项目", exact: true });
      await projects.getByRole("button", { name: "未归类" }).scrollIntoViewIfNeeded();
      await projects.hover();
    },
  },
  // The engine preview's own notice that it shows sample data (src/api/engine.ts).
  { file: "extra-sample-preview.png", query: "?sample-preview", act: homeTitle },
  {
    file: "home-activity-tooltip.png",
    act: async (page) => {
      await homeTitle(page);
      // The design's card is over catch-playground's 6th day, 11 月 9 日 on its 11 月 17 日.
      const row = page.getByRole("main").getByRole("button", { name: /^catch-playground/ });
      await row.locator(".activity-column").nth(5).hover();
    },
  },
  {
    file: "extra-home-update-available.png",
    light: true,
    setup: (page) => updateStandIn(page, false, false, undefined, "downloading"),
    act: async (page) => {
      await page.getByRole("button", { name: "正在下载 v0.1.1" }).waitFor();
    },
  },
  {
    // Read in General and downloaded, the update keeps its row until Catch restarts on it.
    file: "extra-home-update-downloaded.png",
    setup: (page) => updateStandIn(page),
    act: async (page) => {
      await page.getByRole("button", { name: "更新说明" }).click();
      await page.getByRole("button", { name: "重启更新" }).waitFor();
      await page.getByRole("button", { name: "返回" }).click();
      await page.getByRole("button", { name: "重启更新 · v0.1.1" }).waitFor();
    },
  },
  {
    file: "rail-agents-tooltip.png",
    act: (page) => page.getByRole("button", { name: /^读取 \d+ 个 Agent/ }).hover(),
  },
  {
    // Catch opened while catch sync writes: it shows what it synced and waits for the store.
    file: "extra-rail-agents-waiting-tooltip.png",
    light: true,
    faults: { writer: "held" },
    act: (page) => page.getByRole("button", { name: /等 catch sync 写完再同步$/ }).hover(),
  },
  {
    // A new parser version parses the archive again: the rail counts its files and says why.
    file: "extra-rail-agents-reindexing-tooltip.png",
    light: true,
    faults: { reindex: "running" },
    act: (page) => page.getByRole("button", { name: /重新整理读过的会话 \d+\/\d+$/ }).hover(),
  },
];
