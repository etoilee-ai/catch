import type { Page } from "@playwright/test";
import { titles } from "../e2e-engine/content/conversation.ts";
import type { Shot } from "./screen-capture.ts";
import { openTitled } from "./screen-navigation.ts";

export const server = "content";

async function openReply(page: Page) {
  await page.setViewportSize({ width: 1100, height: 720 });
  await openTitled(titles.long)(page);
  await page.getByRole("radio", { name: "只看我说的" }).click();
  const question = page.getByRole("article").filter({ hasText: "第 21 轮：" });
  const reply = question.getByRole("button", { name: "查看回复" });
  await reply.hover();
  await reply.press("Enter");
  await page.getByText("第 21 轮改好了。").waitFor();
}

export const shots: Shot[] = [
  { file: "extra-question-reply.png", light: true, act: openReply },
  {
    file: "extra-question-restored.png",
    light: true,
    act: async (page) => {
      await openReply(page);
      await page.getByRole("radio", { name: "只看我说的" }).click();
      await page.getByText("24 次提问").waitFor();
    },
  },
  {
    file: "extra-question-return.png",
    light: true,
    act: async (page) => {
      await openReply(page);
      await page.getByRole("radio", { name: "只看我说的" }).hover();
      await page.getByRole("tooltip").filter({ hasText: "返回刚才的提问" }).waitFor();
    },
  },
];
