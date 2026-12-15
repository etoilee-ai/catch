import type { Shot } from "./screen-capture.ts";

export const server = "design";

export const shots: Shot[] = [
  {
    file: "extra-project-timeline-partial-activity.png",
    light: true,
    // The board's long stretch against an hourly axis ending at 13:00; all content stays recorded.
    setup: async (page) => {
      await page.clock.setFixedTime(new Date("2026-11-17T12:00:00+08:00"));
    },
    act: async (page) => {
      await page.getByRole("button", { name: "catch-playground", exact: true }).click();
      await page.getByRole("radio", { name: "今天", exact: true }).click();
      const row = page.locator(".tree-row", { has: page.getByRole("button", { name: /^主窗口改/ }) });
      await row.locator('.timeline-capsule[title*="本范围内"]').waitFor();
      await row.hover();
    },
  },
  {
    file: "extra-project-timeline-long-activity.png",
    light: true,
    act: async (page) => {
      await page.getByRole("button", { name: "catch-playground", exact: true }).click();
      await page.getByRole("radio", { name: "今天", exact: true }).click();
      const row = page.locator(".tree-row", { has: page.getByRole("button", { name: /^主窗口改/ }) });
      await row.locator(".timeline-capsule").first().waitFor();
      await row.hover();
    },
  },
];
