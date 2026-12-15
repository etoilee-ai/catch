import { appendFile, readFile } from "node:fs/promises";
import { join } from "node:path";

import type { Page } from "@playwright/test";

import { codexFiles, isolatedCodex } from "../e2e-engine/design/sample.ts";
import type { DevServerClient } from "../e2e-engine/dev-server.ts";
import { updateStandIn } from "../e2e-engine/design/native-stand-in.ts";
import type { Shot } from "./screen-capture.ts";
import { openSettings, openSourceSettings } from "./screen-navigation.ts";

/** The design sample, read by the real engine; updates are the shell's (native stand-in). */
export const server = "design";

/** Waits until the engine's sync is in `state`. */
async function settled(design: DevServerClient, state: string) {
  for (let tries = 0; tries < 200; tries += 1) {
    const sync = (await design.call("syncState")) as { state: string };
    if (sync.state === state) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`the sync never reached ${state}`);
}

/** Opens 设置 with the updater's newer version (`updateStandIn`). */
const openUpdate = (page: Page) => page.getByRole("button", { name: /^设置(?:，有未读更新)?$/ }).click();

export const shots: Shot[] = [
  {
    file: "extra-settings-sources.png",
    start: "markdown-library",
    light: true,
    act: async (page) => {
      await openSourceSettings(page);
      await page.getByRole("list", { name: "项目" }).waitFor();
      await page.mouse.move(0, 0);
    },
  },
  {
    // The design's board has the first project's ··· menu open, its first item under the pointer.
    file: "settings.png",
    light: true,
    act: async (page) => {
      await openSourceSettings(page);
      await page.getByRole("button", { name: "「catch-playground」的更多操作" }).click();
      await page.getByRole("menuitem", { name: "改名称和颜色" }).hover();
    },
  },
  {
    file: "extra-settings-unreadable.png",
    // Two Codex records the engine isolated.
    faults: isolatedCodex,
    act: async (page) => {
      await openSourceSettings(page);
      await page.getByRole("button", { name: /个记录读不了/ }).click();
    },
  },
  {
    // The design's Codex row: read in full, then a sync that could not read two of its records,
    // seen a minute later. The row keeps the time of the read that got them all.
    file: "extra-settings-unreadable-after-full-sync.png",
    prepare: async (design) => {
      await settled(design, "synced");
      await design.setFaults(isolatedCodex);
      const home = await design.homeDir();
      // Codex writes each session's first record again, and the parser stops on it.
      for (const file of [codexFiles.nginx, codexFiles.timezone]) {
        const path = join(home, file);
        const [first] = (await readFile(path, "utf8")).split("\n");
        await appendFile(path, `${first}\n`);
      }
      await settled(design, "synced_with_errors");
    },
    act: async (page, design) => {
      // The engine's clock runs on from the design's moment, so the minute counts from its read.
      const sources = (await design.call("sourceHealth")) as {
        unreadable: unknown[];
        last_complete_sync: number | null;
      }[];
      const read = sources.find((source) => source.unreadable.length > 0)?.last_complete_sync;
      if (read == null) throw new Error("the source that could not be read was read in full before");
      await page.clock.setFixedTime(new Date(read + 60_000));
      await openSourceSettings(page);
      await page.getByRole("button", { name: /个记录读不了/ }).waitFor();
    },
  },
  {
    file: "extra-settings-general-appearance.png",
    light: true,
    act: async (page) => {
      await openSettings(page);
      await page.getByRole("radiogroup", { name: "主题" }).waitFor();
    },
  },
  {
    file: "extra-settings-general-language.png",
    act: async (page) => {
      await openSettings(page);
      await page.getByRole("combobox", { name: "界面语言" }).waitFor();
    },
  },
  {
    file: "extra-settings-general-update.png",
    light: true,
    setup: (page) => updateStandIn(page),
    act: async (page) => {
      await openUpdate(page);
      await page.getByRole("listitem").filter({ hasText: "全局搜索支持按资料标题查找来源对话。" }).waitFor();
    },
  },
  {
    file: "extra-settings-general-update-downloaded.png",
    light: true,
    setup: (page) => updateStandIn(page),
    act: async (page) => {
      await openUpdate(page);
      await page.getByRole("button", { name: "重启更新" }).waitFor();
    },
  },
  {
    // The sample merges no directory, so the shot merges research into catch as the user would.
    file: "extra-settings-merged.png",
    act: async (page) => {
      await openSourceSettings(page);
      await page.getByRole("button", { name: "「catch」的更多操作" }).click();
      await page.getByRole("menuitem", { name: "和另一个项目合并" }).click();
      await page.getByRole("button", { name: "选要合进来的项目" }).click();
      await page.getByRole("menuitemradio", { name: /^research（/ }).click();
      await page.getByRole("alertdialog").getByRole("button", { name: "合并", exact: true }).click();
      await page.getByRole("button", { name: /个目录已合并/ }).click();
    },
  },
  {
    file: "extra-settings-place.png",
    act: async (page) => {
      await openSourceSettings(page);
      await page.getByRole("button", { name: "归到项目", exact: true }).click();
      await page.getByRole("button", { name: "归到项目", exact: true }).last().scrollIntoViewIfNeeded();
    },
  },
  {
    file: "extra-settings-hidden.png",
    act: async (page) => {
      await openSourceSettings(page);
      await page.getByRole("button", { name: "「research」的更多操作" }).click();
      await page.getByRole("menuitem", { name: "不再显示这个项目" }).click();
      await page.getByRole("button", { name: "不再显示", exact: true }).click();
      await page.getByRole("button", { name: /^已隐藏的项目/ }).click();
      await page.getByRole("button", { name: /^已隐藏的项目/ }).scrollIntoViewIfNeeded();
    },
  },
];
