import type { Page } from "@playwright/test";
import type { Shot } from "./screen-capture.ts";
import { showAllProjects } from "./screen-navigation.ts";

/** Identically named projects use the shortest distinguishing parent path. */
export const server = "content";
const showWork = async (page: Page) => {
  await page
    .getByRole("main")
    .getByRole("button", { name: /^work（layout）/ })
    .scrollIntoViewIfNeeded();
  await page.mouse.move(0, 0);
};
const showBoard = async (page: Page) => {
  await showAllProjects(page);
  await page
    .getByRole("main")
    .getByRole("button", { name: /^看看布局的问题/ })
    .scrollIntoViewIfNeeded();
};

export const shots: Shot[] = [
  { file: "extra-home-repeated-projects.png", light: true, act: showWork },
  { file: "extra-board-repeated-projects.png", act: showBoard },
  {
    file: "extra-repeated-project-artifact-preview.png",
    act: async (page: Page) => {
      await showBoard(page);
      await page
        .getByRole("main")
        .getByRole("button", { name: /^适配器待办/ })
        .click();
      await page.getByRole("region", { name: "资料预览" }).getByText("work（adapter）").waitFor();
      await page.getByRole("heading", { name: "全部项目" }).hover();
    },
  },
];
