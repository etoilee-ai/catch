import { titles } from "../e2e-engine/content/conversation.ts";
import type { Shot } from "./screen-capture.ts";
import { openPage, openTitled } from "./screen-navigation.ts";

/** The content fixture, read by the real engine. */
export const server = "content";

export const shots: Shot[] = [
  {
    // The engine lists no plain-text artifacts; a web page's source is the one in a file viewer.
    file: "extra-file-preview-document.png",
    light: true,
    act: async (page) => {
      await openPage("资料")(page);
      await page.getByRole("button", { name: "plan.html", exact: true }).locator(".artifact-path").click();
      await page.getByRole("region", { name: "资料预览" }).getByRole("radio", { name: "源码" }).click();
      await page.locator(".plain-file [data-line]").first().waitFor();
    },
  },
  {
    file: "extra-file-preview-large.png",
    light: true,
    act: async (page) => {
      await openTitled(titles.large)(page);
      await page.getByRole("button", { name: /^预览文件：codex\.mjs:\d+$/u }).click();
      await page.locator('[data-line="40000"][data-selected-line]').waitFor();
    },
  },
];
