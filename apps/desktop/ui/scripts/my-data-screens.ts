import type { Shot } from "./screen-capture.ts";
import { openSettings } from "./screen-navigation.ts";

export const server = "design";
export const shots: Shot[] = ["storage", "markdown", "all"].map((mode): Shot => ({
  file: "extra-my-data-" + mode + ".png",
  light: true,
  start: "markdown-library",
  act: async (page) => {
    await openSettings(page);
    await page.getByRole("button", { name: /我的数据|My data/ }).click();
    const clear = page.getByRole("button", { name: /清理…|Clear…/ });
    await clear.first().waitFor();
    if (mode === "storage") return;
    await clear.nth(mode === "markdown" ? 0 : 1).click();
    await page.getByRole("alertdialog").waitFor();
  },
}));
