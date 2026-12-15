import type { Shot } from "./screen-capture.ts";
import { titles } from "../e2e-engine/content/conversation.ts";

export const server = "content";

export const shots: Shot[] = [
  { file: "extra-search-conversation-location.png", light: true, query: "第 3 轮", title: titles.long },
  {
    file: "extra-search-child-location.png",
    light: true,
    query: "运行 npm test 验证旧格式",
    title: titles.streaming,
  },
].map(({ file, light, query, title }) => ({
  file,
  light,
  act: async (page) => {
    await page.getByRole("button", { name: "全部项目", exact: true }).click();
    await page.getByRole("searchbox", { name: "搜索对话" }).fill(query);
    await page.getByRole("button", { name: new RegExp(`^${title}`) }).click();
    await page.locator("[data-prompt-target]").waitFor();
    // Keep the pulse visible in a deterministic comparison frame.
    await page.locator("[data-prompt-target] > .message").evaluate((element) => {
      const row = element as unknown as {
        getAnimations: (options: { subtree: boolean }) => { pause: () => void; currentTime: number }[];
      };
      for (const animation of row.getAnimations({ subtree: true })) {
        animation.pause();
        animation.currentTime = 0;
      }
    });
  },
}));
