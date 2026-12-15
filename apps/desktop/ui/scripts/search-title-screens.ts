import type { Shot } from "./screen-capture.ts";
import { titles } from "../e2e-engine/content/conversation.ts";

export const server = "content";

export const shots: Shot[] = (["zh-CN", "en-US"] as const).flatMap((locale) =>
  [
    { name: "only", query: "很长的方案" },
    { name: "and-body", query: "方案" },
  ].map(({ name, query }) => ({
    file: `extra-search-title-${name}${locale === "en-US" ? "-en" : ""}.png`,
    locale,
    light: true,
    act: async (page) => {
      await page.getByRole("button", { name: /^(全部项目|All projects)$/ }).click();
      await page.getByRole("searchbox", { name: /^(搜索对话|Search conversations)$/ }).fill(query);
      const result = page.getByRole("button", { name: new RegExp(`^${titles.large}`) });
      await result.locator("mark").waitFor();
      await result.click();
      await page.getByText("把方案写进 docs/plan.html，逐行列出来。", { exact: true }).waitFor();
    },
  })),
);
