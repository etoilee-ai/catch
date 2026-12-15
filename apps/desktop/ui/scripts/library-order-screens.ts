import type { Shot } from "./screen-capture.ts";

export const server = "design";
export const shots: Shot[] = [
  {
    file: "extra-library-activity-order.png",
    light: true,
    start: "markdown-library",
    act: async (page) => {
      await page
        .getByRole("navigation", { name: "页面" })
        .getByRole("button", { name: "research", exact: true })
        .click();
      await page.getByRole("button", { name: "阅读会话库" }).click();
      await page.locator(".library-leaf").filter({ hasText: "save_note" }).click();
      await page.locator(".library-author").first().waitFor();
    },
  },
];
