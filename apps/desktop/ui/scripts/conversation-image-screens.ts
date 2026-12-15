import type { Page } from "@playwright/test";
import type { Shot } from "./screen-capture.ts";
import { files, titles } from "../e2e-engine/content/conversation.ts";
import { openTitled } from "./screen-navigation.ts";

/** The content fixture, read by the real engine. */
export const server = "content";

const open = async (page: Page) => {
  await openTitled(titles.pasted)(page);
  await page.getByRole("radio", { name: "只看我说的" }).click();
};

const openToolConversation = async (page: Page) => {
  await openTitled(titles.pictures)(page);
  await page.getByRole("radio", { name: "精简", exact: true }).click();
};

const expandTool = async (page: Page, file = "home.png") => {
  await page.getByText(`读取文件 · ${file}`, { exact: true }).click();
  await page.getByRole("button", { name: `查看原图：读取文件 · ${file}`, exact: true }).waitFor();
};

export const shots: Shot[] = [
  {
    file: "extra-conversation-image-original-failed.png",
    light: true,
    prepare: (engine) =>
      engine.control({
        method: "chatHistoryDetail",
        error: { kind: "history", reason: { code: "output_changed" } },
      }),
    act: async (page) => {
      await open(page);
      await page.getByRole("button", { name: /^查看原图：/ }).click();
      await page
        .getByRole("dialog")
        .getByText(/图片读取失败/)
        .waitFor();
    },
  },

  {
    file: "extra-conversation-tool-image-collapsed.png",
    light: true,
    act: openToolConversation,
  },
  {
    file: "extra-conversation-parallel-tool-images.png",
    light: true,
    act: async (page) => {
      await openToolConversation(page);
      await page.getByText("工作过程", { exact: true }).click();
      await expandTool(page);
      await expandTool(page, "all-projects-conversation.png");
      await page.getByRole("group", { name: "对话记录" }).evaluate((element) => {
        (element as unknown as { scrollTop: number }).scrollTop = 0;
      });
    },
  },
  {
    file: "extra-conversation-tool-image.png",
    light: true,
    act: async (page) => {
      await openToolConversation(page);
      await page.getByText("工作过程", { exact: true }).click();
      await expandTool(page);
    },
  },
  {
    file: "extra-conversation-tool-image-viewer.png",
    light: true,
    act: async (page) => {
      await openToolConversation(page);
      await page.getByText("工作过程", { exact: true }).click();
      await expandTool(page);
      await page.getByRole("button", { name: "查看原图：读取文件 · home.png" }).click();
      await page.getByRole("dialog", { name: "图片预览：读取文件 · home.png" }).waitFor();
    },
  },
  {
    file: "extra-conversation-image.png",
    light: true,
    act: async (page) => {
      await open(page);
      await page.getByRole("button", { name: /^查看原图：/ }).waitFor();
    },
  },
  {
    file: "extra-conversation-image-viewer.png",
    light: true,
    act: async (page) => {
      await open(page);
      await page.getByRole("button", { name: /^查看原图：/ }).click();
      await page.getByRole("dialog", { name: /^图片预览：/ }).waitFor();
    },
  },
  {
    file: "extra-conversation-image-unavailable.png",
    light: true,
    // The agent's file is refused once read; the archive keeps no image bytes.
    prepare: (engine) => engine.setFaults({ unreadable: [files.pasted] }),
    act: async (page) => {
      await open(page);
      await page.getByText("原始图片不可用").waitFor();
    },
  },
];
