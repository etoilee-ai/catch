import { expect, type Page } from "@playwright/test";
import type { Shot } from "./screen-capture.ts";
import { openPage } from "./screen-navigation.ts";

export const server = "design";

const locateArtifact = async (page: Page) => {
  await openPage("资料")(page);
  await page.getByRole("searchbox", { name: "搜索资料" }).fill(".md");
  await page.getByRole("button", { name: "Codex 适配器流式读取方案", exact: true }).click();
  await page.getByRole("region", { name: "资料预览" }).getByRole("button", { name: "打开关联会话" }).click();
  await expect(page.locator(".message-artifact[data-artifact-target]")).toBeInViewport({ ratio: 1 });
};

export const shots: Shot[] = [
  { file: "extra-artifact-source.png", light: true, act: locateArtifact },
  {
    file: "extra-artifact-source-reduced-motion.png",
    light: true,
    act: async (page) => {
      await page.setViewportSize({ width: 720, height: 650 });
      await page.emulateMedia({ reducedMotion: "reduce" });
      await locateArtifact(page);
    },
  },
];
