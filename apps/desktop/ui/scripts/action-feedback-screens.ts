import type { Page } from "@playwright/test";

import { diagnosticsCopyStandIn, openDiagnosticCopy } from "../e2e-engine/design/diagnostics-copy-native.ts";
import { neverAnswers, quitStandIn } from "../e2e-engine/design/native-stand-in.ts";
import { isolatedCodex } from "../e2e-engine/design/sample.ts";
import { continueHere, send } from "../e2e-engine/support/chat.ts";
import type { Shot } from "./screen-capture.ts";
import { openPage, openSourceSettings, openStreamingConversation } from "./screen-navigation.ts";
import { emptyStore, hold } from "./screen-prepare.ts";

/** The design sample, read by the real engine; each action waits on a held call or native answer. */
export const server = "design";

const busy = (page: Page, name: string) =>
  page.locator('button[aria-busy="true"]').filter({ hasText: name }).first().waitFor();

const openProjectMenu = async (page: Page, item: string) => {
  await openSourceSettings(page);
  await page.getByRole("button", { name: "「catch-playground」的更多操作" }).click();
  await page.getByRole("menuitem", { name: item }).click();
};

export const shots: Shot[] = [
  {
    file: "extra-action-stopping.png",
    light: true,
    prepare: hold("chatCancel"),
    act: async (page) => {
      await openStreamingConversation(page);
      await continueHere(page);
      await send(page, "wait for the report");
      await page.getByRole("button", { name: "停止", exact: true }).click();
      await busy(page, "停止");
    },
  },
  {
    file: "extra-action-reconnecting.png",
    light: true,
    act: async (page, engine) => {
      await openStreamingConversation(page);
      await continueHere(page);
      // The scripted agent exits a moment after being told to crash.
      await send(page, "crash now");
      const reconnect = page.getByRole("button", { name: "重新连接", exact: true });
      await reconnect.waitFor();
      // Reconnecting closes the failed connection first, which never finishes.
      await engine.control({ method: "chatClose", hold: true });
      await reconnect.click();
      await busy(page, "重新连接");
    },
  },
  {
    file: "extra-action-copying-conversation.png",
    light: true,
    prepare: hold("sessionContext"),
    act: async (page) => {
      await openStreamingConversation(page);
      await page.getByRole("button", { name: "换个 Agent 接着做或复制上下文", exact: true }).click();
      await page.getByRole("menuitem", { name: "复制上下文", exact: true }).click();
      await page.getByText("正在复制对话上下文").waitFor();
    },
  },
  {
    file: "extra-action-copying-project.png",
    light: true,
    prepare: hold("projectContext"),
    act: async (page) => {
      await page.getByRole("button", { name: "catch-playground", exact: true }).first().click();
      await page.getByRole("button", { name: "复制上下文", exact: true }).click();
      await busy(page, "复制上下文");
    },
  },
  {
    file: "extra-action-quit-cancelling.png",
    light: true,
    setup: (page) => quitStandIn(page, 2, { pending: true }),
    act: async (page) => {
      await page.getByRole("button", { name: "取消", exact: true }).click();
      await busy(page, "取消");
    },
  },
  {
    file: "extra-action-quitting-anyway.png",
    light: true,
    // Closing cannot confirm the background stopped, and quitting anyway never finishes.
    setup: (page) => quitStandIn(page, 2, { failure: true, quitAnywayPending: true }),
    act: async (page) => {
      await page.getByRole("button", { name: "继续关闭", exact: true }).click();
      await page.getByRole("button", { name: "仍然退出", exact: true }).click();
      await busy(page, "仍然退出");
    },
  },
  {
    file: "extra-action-copying-message.png",
    light: true,
    // Copying a message masks it first.
    prepare: hold("chatRedact"),
    act: async (page) => {
      await openStreamingConversation(page);
      await continueHere(page);
      // The copy button shows while its message is hovered.
      const head = page
        .locator(".message-head")
        .filter({ has: page.locator("[data-entry-copy]") })
        .first();
      await head.hover();
      await head.locator("[data-entry-copy]").click();
      await page.locator('[data-entry-copy][aria-busy="true"]').first().waitFor();
    },
  },
  {
    file: "extra-action-revealing-artifact.png",
    light: true,
    setup: (page) => neverAnswers(page, ["revealArtifact"]),
    act: async (page) => {
      await openPage("资料")(page);
      await page.getByRole("button", { name: "在 Finder 中显示" }).first().click();
      await page.locator('.artifact-icon-button[aria-busy="true"]').first().waitFor();
    },
  },
  {
    file: "extra-action-starting-handoff.png",
    light: true,
    prepare: hold("chatStartHandoff"),
    act: async (page) => {
      await openStreamingConversation(page);
      await page.getByRole("button", { name: "换个 Agent 接着做或复制上下文", exact: true }).click();
      await page.getByRole("menuitem", { name: "换个 Agent 接着做", exact: true }).click();
      await page.getByRole("button", { name: "脱敏并预览", exact: true }).click();
      await page.getByRole("button", { name: "发送并开始", exact: true }).click();
      await busy(page, "发送并开始");
    },
  },
  {
    file: "extra-action-saving-project.png",
    light: true,
    prepare: hold("changeProject"),
    act: async (page) => {
      await openProjectMenu(page, "改名称和颜色");
      const form = page.getByRole("form", { name: "改名称和颜色" });
      await form.getByRole("textbox").first().fill("catch-playground v1");
      await form.getByRole("button", { name: "保存", exact: true }).click();
      await busy(page, "保存");
      await form.scrollIntoViewIfNeeded();
    },
  },
  {
    file: "extra-action-copying-diagnostics.png",
    light: true,
    faults: isolatedCodex,
    setup: (page) => diagnosticsCopyStandIn(page, "pending"),
    act: async (page) => {
      const diagnostics = await openDiagnosticCopy(page);
      const copy = diagnostics.getByRole("button", { name: "复制诊断信息", exact: true });
      await copy.click();
      await copy.locator(".spinner").waitFor();
      await diagnostics.scrollIntoViewIfNeeded();
    },
  },
  {
    file: "extra-action-quit-cancelling-keyboard.png",
    light: true,
    setup: (page) => quitStandIn(page, 2, { pending: true }),
    act: async (page) => {
      // Pressed from the keyboard, the running choice keeps its focus ring.
      await page.getByRole("button", { name: "取消", exact: true }).focus();
      await page.keyboard.press("Enter");
      await busy(page, "取消");
    },
  },
  {
    file: "extra-action-hiding-project.png",
    light: true,
    prepare: hold("changeProject"),
    act: async (page) => {
      await openProjectMenu(page, "不再显示这个项目");
      await page.getByRole("alertdialog").getByRole("button", { name: "不再显示", exact: true }).click();
      await busy(page, "不再显示");
    },
  },
  {
    file: "extra-action-rescanning.png",
    light: true,
    prepare: async (design) => {
      await emptyStore(design);
      await hold("rescanSources")(design);
    },
    act: async (page) => {
      await page.getByRole("button", { name: "立即重新扫描", exact: true }).click();
      await busy(page, "立即重新扫描");
    },
  },
  {
    file: "extra-action-retrying-sync.png",
    light: true,
    faults: { sync: "blocked" },
    prepare: hold("retrySync"),
    act: async (page) => {
      await page.getByRole("button", { name: /上次同步没有完成/ }).click();
      await page.getByRole("button", { name: "重试", exact: true }).first().click();
      await busy(page, "重试");
    },
  },
  {
    file: "extra-action-opening-install-guide.png",
    light: true,
    prepare: emptyStore,
    setup: (page) => neverAnswers(page, ["openExternalUrl"]),
    act: async (page) => {
      await page.getByRole("button", { name: "安装 Claude Code CLI", exact: true }).click();
      await busy(page, "安装 Claude Code CLI");
    },
  },
];
