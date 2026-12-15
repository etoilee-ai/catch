import type { Shot } from "./screen-capture.ts";

export const server = "design";
export const shots: Shot[] = [
  {
    file: "extra-message-time-held-find.png",
    act: async (page) => {
      await page.getByRole("button", { name: "全部项目", exact: true }).click();
      await page.getByRole("button", { name: /^把 Codex 适配器改成流式读取/ }).click();
      await page.getByRole("button", { name: "在对话中查找", exact: true }).click();
      const input = page.getByRole("searchbox", { name: "在对话中查找", exact: true });
      await input.fill("流式读取");
      const time = page.locator(".message-time").first();
      await time.focus();
      await time.press("Shift+Tab");
      await page.keyboard.press("Tab");
      await page.keyboard.down("Escape");
      if (await input.count()) await input.focus();
      await page.keyboard.down("Escape");
      await page.keyboard.up("Escape");
    },
  },
];
