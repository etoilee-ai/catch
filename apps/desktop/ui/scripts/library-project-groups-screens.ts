import { expect } from "@playwright/test";
import type { Shot } from "./screen-capture.ts";
import { prepareLibraryGroups } from "../e2e-engine/design/library-groups-setup.ts";
import { countEngineReads, settled } from "../e2e-engine/support/settle.ts";

export const server = "design";
export const shots: Shot[] = [
  {
    file: "extra-library-project-groups.png",
    light: true,
    start: "markdown-library",
    setup: async (page) => {
      countEngineReads(page);
    },
    prepare: async (engine) => {
      await prepareLibraryGroups(engine);
    },
    act: async (page) => {
      await page.getByRole("button", { name: "全部项目", exact: true }).click();
      await settled(page);
      await page.getByRole("button", { name: "阅读会话库" }).click();
      await expect(page.locator(".library-tree > .library-folder").first()).toBeVisible();
    },
  },
  {
    file: "extra-library-project-groups-expanded.png",
    light: true,
    start: "markdown-library",
    setup: async (page) => {
      countEngineReads(page);
    },
    prepare: async (engine) => {
      await prepareLibraryGroups(engine);
    },
    act: async (page) => {
      await page.getByRole("button", { name: "全部项目", exact: true }).click();
      await settled(page);
      await page.getByRole("button", { name: "阅读会话库" }).click();
      for (const name of ["已隐藏项目", "仅归档项目"]) {
        await page.locator(".library-tree").getByRole("button", { name, exact: true }).click();
      }
      const archived = page.getByRole("group", { name: "仅归档项目", exact: true });
      await archived.locator(".library-folder > button").first().click();
      await archived.locator(".library-leaf").first().click();
      await expect(page.locator(".library-author").first()).toBeVisible();
    },
  },
];
