import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

import { expect, type Page } from "@playwright/test";

import type { DevServerClient } from "../e2e-engine/dev-server.ts";
import { openStreamingConversation } from "../e2e-engine/design/sample.ts";
import type { Shot } from "./screen-capture.ts";
import { openSourceSettings } from "./screen-navigation.ts";
import { pickCatch } from "./screen-prepare.ts";

/** The design sample, read by the real engine; the scripted agent answers the continued turns. */
export const server = "design";

const editHandoff = async (page: Page) => {
  await openStreamingConversation(page);
  await page.getByRole("button", { name: "换个 Agent 接着做或复制上下文", exact: true }).click();
  await page.getByRole("menuitem", { name: "换个 Agent 接着做", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "编辑上下文" })).toBeEnabled();
};
const openSettingsMenu = async (page: Page) => {
  await openSourceSettings(page);
  await page.getByRole("button", { name: "「catch-playground」的更多操作" }).click();
};
/**
 * A damaged archive a restore kept: the server's store is the home's sibling (apps/dev-server),
 * and the engine reports its `damaged` copies before an exclusion deletes them.
 */
const keepDamagedCopy = async (engine: DevServerClient) => {
  const kept = `${dirname(await engine.homeDir())}/store/damaged/1763368680000`;
  await mkdir(kept, { recursive: true });
  await writeFile(`${kept}/archive.db`, "a damaged archive still holds conversations");
};
/** Adds an excluded directory, which the folder picker answers. */
const addExcluded = async (page: Page) => {
  await openSourceSettings(page);
  await page.getByRole("button", { name: "添加", exact: true }).click();
};

export const shots: Shot[] = [
  {
    file: "extra-actions-project-hide.png",
    light: true,
    act: async (page) => {
      await openSettingsMenu(page);
      await page.getByRole("menuitem", { name: "不再显示这个项目" }).click();
      await page.getByRole("alertdialog").scrollIntoViewIfNeeded();
    },
  },
  {
    file: "extra-actions-project-merge.png",
    light: true,
    act: async (page) => {
      await openSettingsMenu(page);
      await page.getByRole("menuitem", { name: "和另一个项目合并" }).click();
      await page.getByRole("button", { name: "选要合进来的项目" }).click();
      await page.getByRole("menuitemradio", { name: /^catch（/ }).click();
      await page.getByRole("alertdialog").scrollIntoViewIfNeeded();
    },
  },
  {
    file: "extra-actions-exclude.png",
    light: true,
    setup: pickCatch,
    act: async (page) => {
      await addExcluded(page);
      await page.getByRole("alertdialog").scrollIntoViewIfNeeded();
    },
  },
  {
    file: "extra-actions-exclude-damaged.png",
    light: true,
    prepare: keepDamagedCopy,
    setup: pickCatch,
    act: async (page) => {
      await addExcluded(page);
      await page.getByText("恢复备份时保留的损坏数据文件也会一并删除，其中可能有其他项目的对话。").waitFor();
      await page.getByRole("alertdialog").scrollIntoViewIfNeeded();
    },
  },
  { file: "extra-actions-handoff-editing.png", light: true, act: editHandoff },
  {
    file: "extra-actions-handoff-preview.png",
    light: true,
    act: async (page) => {
      await editHandoff(page);
      await page.getByRole("button", { name: "脱敏并预览" }).click();
      await page.getByRole("heading", { name: "确认最终发送内容" }).waitFor();
    },
  },
  {
    file: "extra-actions-handoff-long.png",
    light: true,
    act: async (page) => {
      await editHandoff(page);
      const input = page.getByRole("textbox", { name: "编辑上下文" });
      const context = await input.inputValue();
      // Repeat the design's context to exercise scrolling without introducing other content.
      await input.fill(Array.from({ length: 30 }, () => context).join("\n\n"));
      await page.getByRole("button", { name: "脱敏并预览" }).click();
      await page.getByRole("heading", { name: "确认最终发送内容" }).waitFor();
    },
  },
  {
    file: "extra-actions-handoff-started.png",
    light: true,
    act: async (page) => {
      await editHandoff(page);
      // The instruction reuses the sample's own follow-up message.
      await page.getByRole("textbox", { name: "给新 Agent 的指令（选填）" }).fill("继续检查旧格式的测试");
      await page.getByRole("button", { name: "脱敏并预览" }).click();
      await page.getByRole("button", { name: "发送并开始" }).click();
      await page.getByText("接力上下文", { exact: true }).waitFor();
    },
  },
  {
    file: "extra-actions-send.png",
    light: true,
    act: async (page) => {
      await openStreamingConversation(page);
      await page.getByRole("button", { name: "接着做", exact: true }).click();
      await page.getByRole("textbox", { name: "给 Agent 的消息" }).waitFor();
      await page.getByRole("textbox", { name: "给 Agent 的消息" }).fill("继续检查旧格式的测试");
    },
  },
  {
    file: "extra-actions-reconnect.png",
    light: true,
    // Connecting fails with the system's own words, which 「详情」 keeps behind the reason.
    prepare: (engine) =>
      engine.control({
        method: "chatOpen",
        error: { kind: "failed", message: "Connection closed", retryable: true },
      }),
    act: async (page) => {
      await openStreamingConversation(page);
      await page.getByRole("button", { name: "接着做", exact: true }).click();
      await page.getByRole("button", { name: "重新连接", exact: true }).waitFor();
    },
  },
  {
    file: "extra-actions-project-save.png",
    light: true,
    act: async (page) => {
      await openSourceSettings(page);
      await page.getByRole("button", { name: "「catch-playground」的更多操作" }).click();
      await page.getByRole("menuitem", { name: "改名称和颜色" }).click();
      await page.getByRole("form", { name: "改名称和颜色" }).scrollIntoViewIfNeeded();
    },
  },
];
