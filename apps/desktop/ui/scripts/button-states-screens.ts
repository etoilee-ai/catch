import type { Page } from "@playwright/test";

import { diagnosticsStandIn } from "../e2e-engine/design/native-stand-in.ts";
import { isolatedCodex } from "../e2e-engine/design/sample.ts";
import type { Shot } from "./screen-capture.ts";
import { openSourceSettings, showAllProjects } from "./screen-navigation.ts";

/** The design sample, read by the real engine; diagnostics are the shell's (native stand-in). */
export const server = "design";

async function diagnostics(page: Page, state: "pending" | "failed") {
  await openSourceSettings(page);
  await page.getByRole("button", { name: /个记录读不了/ }).click();
  await page.getByRole("button", { name: "查看诊断信息", exact: true }).click();
  const content = page.locator(state === "failed" ? ".diagnostics .state .button" : ".diagnostics .skeleton");
  await content.waitFor();
  await content.scrollIntoViewIfNeeded();
}

export const shots: Shot[] = [
  ...(["pending", "failed"] as const).map((state): Shot => ({
    file: `extra-buttons-diagnostics-${state}.png`,
    light: true,
    // Two Codex records the engine isolated give the diagnostics something to describe.
    faults: isolatedCodex,
    setup: (page) => diagnosticsStandIn(page, state),
    act: (page) => diagnostics(page, state),
  })),
  {
    file: "extra-buttons-prompt-saving.png",
    light: true,
    prepare: (design) => design.control({ method: "setPromptCommon", hold: true }),
    act: async (page) => {
      await page.getByRole("button", { name: "我的提示词", exact: true }).click();
      // The page keeps the tab chosen last, which the tab-focus shot moves to 常用.
      await page.getByRole("tab", { name: /^全部/ }).click();
      await page.getByRole("button", { name: "标记为常用" }).first().click();
      await page.getByText("保存中…", { exact: true }).waitFor();
    },
  },
  {
    file: "extra-buttons-filter-focus.png",
    light: true,
    act: async (page) => {
      await showAllProjects(page);
      await page.getByRole("button", { name: "所有 Agent", exact: true }).focus();
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("End");
      await page.keyboard.press("Enter");
    },
  },
  {
    file: "extra-buttons-range-focus.png",
    light: true,
    act: async (page) => {
      await page.getByRole("radio", { name: "近 14 天", exact: true }).focus();
      await page.keyboard.press("ArrowRight");
    },
  },
  {
    file: "extra-buttons-tab-focus.png",
    light: true,
    act: async (page) => {
      await page.getByRole("button", { name: "我的提示词", exact: true }).click();
      await page.getByRole("tab", { name: /^全部/ }).focus();
      await page.keyboard.press("ArrowLeft");
    },
  },
];
