import type { Shot } from "./screen-capture.ts";
import { openSearch } from "./screen-navigation.ts";

/** The design sample, read by the real engine; the many hits are the content fixture's. */
export const server = "design";

export const shots: Shot[] = [
  {
    file: "extra-search.png",
    light: true,
    act: async (page) => {
      await openSearch(page);
      await page.getByRole("searchbox").fill("catch");
      const search = page.getByRole("main");
      await search.getByRole("list", { name: "项目", exact: true }).waitFor();
      await search.getByRole("list", { name: "资料", exact: true }).waitFor();
      await search.getByRole("list", { name: "你说过的话", exact: true }).waitFor();
    },
  },
  {
    file: "extra-search-more.png",
    act: async (page) => {
      await openSearch(page);
      await page.getByRole("searchbox").fill("的");
      await page.getByRole("button", { name: "查看更多「你说过的话」结果" }).waitFor();
    },
  },
  {
    file: "extra-search-limit.png",
    // 52 conversations of the content fixture check 流式读取.
    server: "content",
    act: async (page) => {
      await openSearch(page);
      await page.getByRole("searchbox").fill("流式读取");
      await page.getByRole("button", { name: "查看更多「你说过的话」结果" }).click();
      await page.getByText("仅显示最近 50 条。可用更具体的关键词缩小范围。").waitFor();
    },
  },
  {
    file: "extra-search-none.png",
    act: async (page) => {
      await openSearch(page);
      await page.getByRole("searchbox").fill("签名证书");
    },
  },
  {
    file: "extra-search-conversation-title.png",
    act: async (page) => {
      await openSearch(page);
      await page.getByRole("searchbox").fill("三栏布局");
      await page.getByRole("list", { name: "对话", exact: true }).locator("mark").waitFor();
    },
  },
  {
    file: "extra-search-artifact-title.png",
    act: async (page) => {
      await openSearch(page);
      await page.getByRole("searchbox").fill("流式读取方案");
      await page.getByRole("group", { name: "搜索分类" }).getByRole("button", { name: "资料" }).click();
      await page.getByRole("list", { name: "资料" }).locator("mark").waitFor();
    },
  },
];

for (const narrow of [false, true])
  shots.push({
    file: narrow ? "extra-search-preview-narrow.png" : "extra-search-preview.png",
    light: true,
    act: async (page) => {
      if (narrow) await page.setViewportSize({ width: 760, height: 680 });
      await openSearch(page);
      await page.getByRole("searchbox").fill("catch");
      await page
        .getByRole("list", { name: "资料", exact: true })
        .getByRole("button", { name: /Playground MVP/ })
        .click();
      await page.getByRole("region", { name: "资料预览" }).getByRole("heading", { name: /背景/ }).waitFor();
    },
  });

shots.push({
  file: "extra-search-body-preview.png",
  light: true,
  act: async (page) => {
    await openSearch(page);
    await page.getByRole("searchbox").fill("目标用户");
    await page
      .getByRole("list", { name: "资料" })
      .getByRole("button", { name: /PRD.md/ })
      .click();
    await page.locator(".preview-doc [data-reading-match]").waitFor();
  },
});
