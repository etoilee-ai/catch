import type { Shot } from "./screen-capture.ts";
import { openPage, openReferences } from "./screen-navigation.ts";

/** The content fixture, read by the real engine. */
export const server = "content";

export const shots: Shot[] = [
  {
    // The content fixture's prompt with a code block.
    file: "extra-syntax-prompt.png",
    light: true,
    act: async (page) => {
      await openPage("我的提示词")(page);
      await page.getByRole("tab", { name: /^全部/ }).click();
      await page.getByRole("searchbox", { name: "搜索提示词" }).fill("按这段改成流式读取");
      const prompt = page.getByRole("listitem").filter({ hasText: "按这段改成流式读取" });
      await prompt.getByRole("button", { name: /^展开/ }).click();
      await prompt.locator(".prompt-text pre").waitFor();
    },
  },
  {
    file: "extra-syntax-document.png",
    light: true,
    act: async (page) => {
      await openPage("资料")(page);
      await page
        .getByRole("button", { name: "Codex 适配器流式读取方案", exact: true })
        .locator(".artifact-path")
        .click();
      await page.locator(".markdown-content pre").first().waitFor();
    },
  },
  {
    file: "extra-syntax-markdown.png",
    light: true,
    act: async (page) => {
      await openReferences(page);
      await page.locator(".markdown-content pre").first().scrollIntoViewIfNeeded();
    },
  },
];
