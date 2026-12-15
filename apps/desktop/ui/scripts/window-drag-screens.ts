import type { Shot } from "./screen-capture.ts";
import { openStreamingConversation, showAllProjects } from "./screen-navigation.ts";
import { failBusy, hold } from "./screen-prepare.ts";

export const server = "design";

export const shots: Shot[] = [
  {
    file: "extra-all-projects-reading.png",
    prepare: hold("listProjects"),
    act: async (page) => {
      await showAllProjects(page);
      await page.getByRole("list", { name: "正在读取会话" }).waitFor();
    },
  },
  {
    file: "extra-all-projects-read-failed.png",
    prepare: failBusy("listProjects"),
    act: async (page) => {
      await showAllProjects(page);
      await page.getByText("读不到对话", { exact: true }).waitFor();
    },
  },
  {
    file: "extra-all-projects-conversation-focus.png",
    act: async (page) => {
      await openStreamingConversation(page);
      await page.locator(".conversation-focus-action button").click();
    },
  },
  {
    file: "extra-all-projects-conversation-narrow.png",
    act: async (page) => {
      await page.setViewportSize({ width: 720, height: 720 });
      await openStreamingConversation(page);
    },
  },
  {
    file: "extra-all-projects-conversation-list.png",
    act: async (page) => {
      await page.setViewportSize({ width: 720, height: 720 });
      await openStreamingConversation(page);
      await page.getByRole("button", { name: "会话列表", exact: true }).click();
    },
  },
];
