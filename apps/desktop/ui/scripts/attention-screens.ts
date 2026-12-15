import type { Page } from "@playwright/test";

import type { DevServerClient } from "../e2e-engine/dev-server.ts";
import { promptConversation } from "../e2e-engine/support/chat.ts";
import type { Shot } from "./screen-capture.ts";
import { showAllProjects } from "./screen-navigation.ts";
import { emptyStore, failBusy } from "./screen-prepare.ts";

/** The design sample on the real engine; its scripted agent runs the turns 要处理 lists. */
export const server = "design";

const attention = (page: Page) => page.getByRole("region", { name: /^要处理（/ });

/**
 * A turn in each state 要处理 shows, run on the scripted agent: one asks to run tests and waits for
 * the user, one fails, one's agent dies, one finishes while the user is elsewhere and one keeps
 * working.
 */
async function startTurns(page: Page, engine: DevServerClient) {
  await promptConversation(page, /^资料列表按天分组/, "step");
  await promptConversation(page, /^主窗口改三栏布局/, "crash now");
  await promptConversation(page, /^写 MVP 的正式 PRD/, "fail now");
  await promptConversation(page, /^登录页只留 Google 登录/, "wait for me");
  await promptConversation(page, /^把 Codex 适配器改成流式读取/, "run the tests");
  await page.getByRole("region", { name: "需要你的授权" }).waitFor();
  await engine.stepAgent({
    updates: [
      {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "按天分组改好了。" },
      },
    ],
    end: "end_turn",
  });
  await showAllProjects(page);
  const items = attention(page).getByRole("button", { name: /^(等你批准|失败了|中断了|完成了|进行中) · / });
  for (const state of ["等你批准", "失败了", "中断了", "完成了", "进行中"]) {
    await items.filter({ hasText: state }).first().waitFor();
  }
}

export const shots: Shot[] = [
  {
    file: "extra-home-empty.png",
    prepare: emptyStore,
    act: (page: Page) => page.getByRole("heading", { name: "还没有找到对话" }).waitFor(),
  },
  {
    file: "extra-all-projects-empty.png",
    prepare: emptyStore,
    act: async (page: Page) => {
      await showAllProjects(page);
      await page.getByRole("button", { name: "在设置中选择会话位置" }).waitFor();
    },
  },
  {
    file: "extra-settings-sources-from-empty.png",
    prepare: emptyStore,
    act: async (page: Page) => {
      await page.getByRole("button", { name: "在设置中选择会话位置" }).click();
      await page.getByRole("button", { name: "更换 Codex 的配置目录" }).waitFor();
    },
  },
  {
    file: "extra-home-attention.png",
    light: true,
    act: async (page, engine) => {
      await startTurns(page, engine);
      await page.getByRole("button", { name: "首页", exact: true }).click();
      await page.getByRole("heading", { name: /^要处理/ }).waitFor();
    },
  },
  {
    file: "extra-all-projects-attention.png",
    light: true,
    act: startTurns,
  },
  {
    file: "extra-all-projects-attention-read-failed.png",
    prepare: failBusy("attentionList"),
    act: async (page: Page) => {
      await showAllProjects(page);
      await page.getByText(/^读不到要处理的对话/).waitFor();
    },
  },
];
