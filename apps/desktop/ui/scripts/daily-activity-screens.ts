import type { Shot } from "./screen-capture.ts";
import { homeTitle } from "./screen-navigation.ts";

export const server = "design";

/** The same recorded days at both widths, so column heights can change without changing the frame. */
export const shots: Shot[] = [
  { file: "extra-home-daily.png", light: true, act: homeTitle },
  {
    file: "extra-home-daily-keyboard.png",
    light: true,
    act: async (page) => {
      await homeTitle(page);
      const row = page.getByRole("main").getByRole("button", { name: /^catch-playground/ });
      await row.focus();
      await row.press("ArrowLeft");
      await row.locator(".activity-card-title").filter({ hasText: "11 月 16 日" }).waitFor();
    },
  },
  {
    file: "extra-home-daily-tooltip.png",
    act: async (page) => {
      await homeTitle(page);
      await page
        .getByRole("main")
        .getByRole("button", { name: /^catch-playground/ })
        .locator(".activity-column")
        .last()
        .hover();
    },
  },
  {
    file: "extra-home-daily-narrow.png",
    light: true,
    act: async (page) => {
      await page.setViewportSize({ width: 720, height: 800 });
      await homeTitle(page);
    },
  },
];
