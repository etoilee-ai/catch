import type { Shot } from "./screen-capture.ts";
import { openStreamingConversation } from "../e2e-engine/design/sample.ts";
import { composer, continueHere } from "../e2e-engine/support/chat.ts";

export const server = "design";
export const shots: Shot[] = [
  {
    file: "extra-search-kept-draft.png",
    light: true,
    act: async (page) => {
      await openStreamingConversation(page);
      await continueHere(page);
      await composer(page).fill("跑一下测试");
      await page.getByRole("searchbox", { name: "搜索对话" }).fill("Windows");
      await page.getByText("当前对话不在搜索结果中").waitFor();
    },
  },
  {
    file: "extra-artifact-new-result.png",
    act: async (page) => {
      await page.getByRole("button", { name: "资料", exact: true }).click();
      const search = page.getByRole("searchbox", { name: "搜索资料" });
      await search.fill("目标用户");
      await page.getByRole("button", { name: /Catch Playground MVP/ }).click();
      await page.getByRole("region", { name: "资料预览" }).waitFor();
      await search.fill("issues");
      await page.getByRole("button", { name: "issues.csv" }).waitFor();
    },
  },
  {
    file: "extra-search-keyboard.png",
    act: async (page) => {
      await page.getByRole("button", { name: "搜索", exact: true }).click();
      const input = page.getByRole("searchbox");
      await input.fill("Codex");
      await page.locator(".search-list button").first().waitFor();
      await input.press("ArrowDown");
    },
  },
];
