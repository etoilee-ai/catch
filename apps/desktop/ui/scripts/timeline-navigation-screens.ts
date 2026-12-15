import type { Page } from "@playwright/test";
import type { Shot } from "./screen-capture.ts";

export const server = "design";

/** The design's recorded conversations viewed eight days later, without adding sample content. */
const setup = async (page: Page) => {
  await page.clock.setFixedTime(new Date("2026-11-25T16:38:00+08:00"));
};
const open = async (page: Page) => {
  await page.getByRole("button", { name: "catch-playground", exact: true }).click();
  await page
    .locator(".tree-timeline")
    .getByRole("button", { name: /定位到.*会话/ })
    .first()
    .waitFor();
};
const locate = async (page: Page) => {
  await open(page);
  await page
    .locator(".tree-timeline")
    .getByRole("button", { name: /定位到.*会话/ })
    .first()
    .click();
  await page.locator(".timeline-capsule[data-located]").waitFor();
  await page.mouse.move(0, 0);
};

export const shots: Shot[] = [
  {
    file: "extra-all-projects-timeline-history.png",
    setup,
    light: true,
    act: async (page) => {
      await page.getByRole("button", { name: "全部项目", exact: true }).click();
      await page
        .locator(".tree-timeline")
        .getByRole("button", { name: /定位到.*会话/ })
        .first()
        .click();
      await page.locator(".timeline-capsule[data-located]").waitFor();
      await page.mouse.move(0, 0);
    },
  },
  {
    file: "extra-project-timeline-earlier-focused.png",
    setup,
    act: async (page) => {
      await open(page);
      await page.keyboard.press("Tab");
      await page
        .locator(".tree-timeline")
        .getByRole("button", { name: /定位到.*会话/ })
        .first()
        .focus();
    },
  },
  { file: "extra-project-timeline-earlier.png", setup, light: true, act: open },
  { file: "extra-project-timeline-history.png", setup, light: true, act: locate },
  {
    file: "extra-project-timeline-history-day.png",
    setup,
    light: true,
    act: async (page) => {
      await locate(page);
      await page.getByRole("radio", { name: "日", exact: true }).click();
    },
  },
  {
    file: "extra-project-timeline-history-reading.png",
    setup,
    act: async (page, engine) => {
      await open(page);
      await engine.control({ method: "sessionActivity", hold: true });
      await page
        .locator(".tree-timeline")
        .getByRole("button", { name: /定位到.*会话/ })
        .first()
        .click();
      await page.getByRole("status", { name: "正在读取时间线", exact: true }).waitFor();
    },
  },
  {
    file: "extra-project-timeline-history-failed.png",
    setup,
    act: async (page, engine) => {
      await open(page);
      await engine.control({
        method: "sessionActivity",
        error: { kind: "failed", message: "timeline test failure" },
      });
      await page
        .locator(".tree-timeline")
        .getByRole("button", { name: /定位到.*会话/ })
        .first()
        .click();
      await page.getByRole("alert").waitFor();
    },
  },
];
