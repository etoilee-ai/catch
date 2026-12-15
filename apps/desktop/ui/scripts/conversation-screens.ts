import { createWriteStream } from "node:fs";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

import type { Page } from "@playwright/test";

import type { DevServerClient } from "../e2e-engine/dev-server.ts";
import {
  codexFiles,
  movedWorktree,
  openStreamingConversation,
  streamingAgent,
} from "../e2e-engine/design/sample.ts";
import { composer, continueHere, send } from "../e2e-engine/support/chat.ts";
import type { Shot } from "./screen-capture.ts";
import { pickCatch } from "./screen-prepare.ts";

/** The design sample, read by the real engine; the scripted agent answers the continued turns. */
export const server = "design";

/** Read once, the streaming conversation's worktree is gone. */
const moveWorktree = (engine: DevServerClient) => engine.setFaults(movedWorktree);

/** The scripted agent asks before running the tests a prompt mentions. */
const openPendingApproval = async (page: Page) => {
  await openStreamingConversation(page);
  await continueHere(page);
  await send(page, "改完跑一下 tests");
  await page.getByRole("button", { name: "允许一次", exact: true }).waitFor();
};

/** Connecting finds no working directory (`movedWorktree`). */
const openMovedWorktree = async (page: Page) => {
  await openStreamingConversation(page);
  await page.getByRole("button", { name: "接着做", exact: true }).click();
  await page.getByRole("heading", { name: "找不到原来的工作目录" }).waitFor();
};

/** One record past the 64 MB a history reads, appended to the streaming conversation's file. */
const tooLargeRecord = async (engine: DevServerClient) => {
  const megabyte = "A".repeat(1024 * 1024);
  // Written a megabyte at a time rather than built whole in memory.
  function* record() {
    yield '{"type":"response_item","payload":{"type":"message","role":"assistant","content":[{"type":"output_text","text":"';
    for (let written = 0; written < 65; written++) yield megabyte;
    yield '"}]}}\n';
  }
  const file = `${await engine.homeDir()}/${codexFiles.streaming}`;
  await pipeline(Readable.from(record()), createWriteStream(file, { flags: "a" }));
};

export const shots: Shot[] = [
  {
    file: "extra-history-permission-denied.png",
    light: true,
    // Read once, the conversation's file is refused before its history is opened.
    prepare: (engine) => engine.setFaults({ unreadable: [codexFiles.streaming] }),
    act: async (page) => {
      await openStreamingConversation(page);
      await page.getByText(/读取原始记录的权限不足/).waitFor();
    },
  },
  {
    file: "extra-history-record-too-large.png",
    light: true,
    prepare: tooLargeRecord,
    act: async (page) => {
      await openStreamingConversation(page);
      await page.getByText("单条记录过大", { exact: true }).click();
      await page.getByText(/原文仍在源文件中/).scrollIntoViewIfNeeded();
    },
  },
  {
    file: "extra-conversation-running.png",
    light: true,
    act: async (page) => {
      await openStreamingConversation(page);
      await continueHere(page);
      // The scripted agent works until stopped when told to wait.
      await send(page, "继续检查旧格式的测试，wait");
      await page.getByText("选择发给本轮或排队发送", { exact: true }).waitFor();
      await composer(page).fill("下一轮核对测试报告");
      await page.getByRole("button", { name: "排队发送", exact: true }).click();
      await page.getByText("排队中 · 本轮结束后发送", { exact: true }).waitFor();
      await page
        .getByRole("status")
        .filter({ hasText: /^进行中$/ })
        .waitFor();
    },
  },
  { file: "extra-conversation-pending.png", light: true, act: openPendingApproval },
  {
    file: "extra-conversation-pending-options.png",
    light: true,
    act: async (page) => {
      await openPendingApproval(page);
      await page.getByRole("button", { name: "更多授权选项" }).click();
      await page.getByRole("menu", { name: "更多授权选项" }).waitFor();
      await page.mouse.move(0, 0);
    },
  },
  {
    file: "extra-conversation-review.png",
    act: async (page) => {
      await openStreamingConversation(page);
      await continueHere(page);
      await send(page, "please review the change");
      await page.getByText("Switched codex.mjs to streaming reads.", { exact: true }).waitFor();
      await page.getByRole("radio", { name: "精简", exact: true }).click();
      await page.getByText("查看本轮变更", { exact: true }).click();
      await page.getByText("本轮变更 · 2 个文件", { exact: true }).waitFor();
    },
  },
  {
    file: "extra-recover-moved-worktree.png",
    prepare: moveWorktree,
    setup: pickCatch,
    act: async (page) => {
      await openMovedWorktree(page);
      await page.getByRole("button", { name: "选择工作目录" }).click();
      await page.getByLabel("编辑上下文").waitFor();
    },
  },
  {
    file: "extra-chat-cli-missing.png",
    prepare: (engine) => engine.controlAgent({ missingCli: [streamingAgent] }),
    act: async (page) => {
      await openStreamingConversation(page);
      await page.getByRole("heading", { name: "需要安装 Codex CLI" }).waitFor();
    },
  },
  {
    file: "extra-chat-login-required.png",
    prepare: (engine) => engine.controlAgent({ open: "login_required" }),
    act: async (page) => {
      await openStreamingConversation(page);
      await page.getByRole("button", { name: "接着做", exact: true }).click();
      await page.getByRole("heading", { name: "Codex 需要登录" }).waitFor();
    },
  },
  {
    file: "extra-chat-directory-missing.png",
    prepare: moveWorktree,
    setup: pickCatch,
    act: openMovedWorktree,
  },
];
