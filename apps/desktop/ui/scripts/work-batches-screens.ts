import type { Page } from "@playwright/test";

import type { DevServerClient } from "../e2e-engine/dev-server.ts";
import { openWorkBatches, openWorkOutput, startWork, workSteps } from "../e2e-engine/design/work.ts";
import type { Shot } from "./screen-capture.ts";

/** The design sample, read by the real engine. */
export const server = "design";

/** The stepped Codex turn's first commands and progress wait for the prompt that asks for them. */
const prepare = async (design: DevServerClient) => design.stepAgent(workSteps(await design.homeDir())[0]);
const opened = (open: (page: Page) => Promise<void>) => async (page: Page) => {
  await startWork(page);
  await open(page);
};

export const shots: Shot[] = [
  { file: "extra-conversation-work-batches.png", light: true, prepare, act: opened(openWorkBatches) },
  { file: "extra-conversation-work-batches-full.png", light: true, prepare, act: opened(openWorkOutput) },
  {
    file: "extra-conversation-work-batches-narrow.png",
    light: true,
    prepare,
    act: async (page) => {
      await page.setViewportSize({ width: 720, height: 720 });
      await opened(openWorkOutput)(page);
    },
  },
  {
    file: "extra-conversation-work-batches-900.png",
    light: true,
    prepare,
    act: async (page) => {
      await page.setViewportSize({ width: 900, height: 650 });
      await opened(openWorkOutput)(page);
    },
  },
  {
    file: "extra-conversation-work-batches-two-runs.png",
    prepare,
    act: async (page, engine) => {
      await opened(openWorkOutput)(page);
      for (const step of workSteps(await engine.homeDir()).slice(1, 4)) await engine.stepAgent(step);
      const second = page.locator("details.tool-run").last();
      await second.locator(":scope > summary").filter({ hasText: "运行命令 1 次" }).waitFor();
      await second.locator(":scope > summary").click();
    },
  },
];
