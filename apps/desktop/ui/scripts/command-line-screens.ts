import { mkdir, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { diagnosticsCopyStandIn } from "../e2e-engine/design/diagnostics-copy-native.ts";
import type { DevServerClient } from "../e2e-engine/dev-server.ts";
import type { Shot } from "./screen-capture.ts";
import { openLibrarySettings } from "./screen-navigation.ts";

/** The design sample, whose home holds each agent's folder as the user's computer would. */
export const server = "design";

/**
 * A folder the user wrote where Claude Code's Skill would go, and a Codex that has not run yet: the
 * two rows that cannot install.
 */
async function blocked(engine: DevServerClient) {
  const home = await engine.homeDir();
  const { command } = (await engine.call("agentSkills")) as { command: string };
  const folder = join(home, ".claude", "skills", command);
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, "SKILL.md"), "# My own notes\n");
  await rename(join(home, ".codex"), join(home, ".codex-elsewhere"));
}

/** Claude Code's folder holds a marker that cannot be read as a file, as one the user may not read. */
async function unreadable(engine: DevServerClient) {
  const home = await engine.homeDir();
  const { command } = (await engine.call("agentSkills")) as { command: string };
  await mkdir(join(home, ".claude", "skills", command, ".catch-skill.json"), { recursive: true });
}

/** Markdown library, prompt examples and the optional Skill in conversation reuse settings. */
export const shots: Shot[] = [
  {
    start: "markdown-library",
    file: "extra-settings-command-line.png",
    light: true,
    act: async (page) => {
      await openLibrarySettings(page);
      await page.getByText("已同步", { exact: true }).waitFor();
      await page.getByRole("list", { name: "Agent Skill" }).waitFor();
      await page.mouse.move(0, 0);
    },
  },
  ...[1280, 720].map((width): Shot => ({
    start: "markdown-library",
    file: width === 1280 ? "extra-settings-reuse-examples.png" : "extra-settings-reuse-examples-narrow.png",
    light: true,
    act: async (page) => {
      await page.setViewportSize({ width, height: 800 });
      await openLibrarySettings(page);
      await page.getByText("已同步", { exact: true }).waitFor();
      await page.getByRole("button", { name: "查看使用示例" }).click();
      await page.getByRole("combobox", { name: "选择项目" }).waitFor();
      await page.mouse.move(0, 0);
    },
  })),
  ...(["loading", "failed", "selected"] as const).map((state): Shot => ({
    start: "markdown-library",
    file: `extra-settings-reuse-project-${state}.png`,
    prepare: async (engine) => {
      if (state === "loading") await engine.control({ method: "libraryFolders", hold: true });
      if (state === "failed")
        await engine.control({
          method: "libraryFolders",
          error: { kind: "failed", message: "Permission denied (os error 13)", retryable: true },
        });
    },
    act: async (page) => {
      await openLibrarySettings(page);
      await page.getByRole("button", { name: "查看使用示例" }).click();
      if (state === "loading") await page.getByLabel("正在读取项目目录").waitFor();
      if (state === "failed") await page.getByText(/无法读取项目目录/).waitFor();
      if (state === "selected")
        await page.getByRole("combobox", { name: "选择项目" }).selectOption({ index: 1 });
      await page.mouse.move(0, 0);
    },
  })),
  ...(["focus", "pending", "copied", "failed"] as const).map((state): Shot => ({
    start: "markdown-library",
    file: `extra-settings-reuse-${state}.png`,
    setup: (page) => diagnosticsCopyStandIn(page, state === "focus" || state === "copied" ? "ready" : state),
    act: async (page) => {
      await openLibrarySettings(page);
      await page.getByRole("button", { name: "查看使用示例" }).click();
      const copy = page.getByRole("button", { name: "复制提问「了解我的偏好」" });
      await page.mouse.move(0, 0);
      if (state === "focus") {
        await copy.waitFor();
        await page.getByRole("combobox", { name: "选择项目" }).press("Tab");
        await copy.and(page.locator(":focus-visible")).waitFor();
        return;
      }
      await copy.click();
      await page.mouse.move(0, 0);
      if (state === "pending") await copy.locator(".spinner").waitFor();
      if (state === "copied") await copy.filter({ hasText: "已复制" }).waitFor();
      if (state === "failed") await page.getByRole("alert").waitFor();
    },
  })),
  {
    start: "markdown-library",
    locale: "en-US",
    file: "extra-settings-reuse-examples-narrow-en.png",
    act: async (page) => {
      await page.setViewportSize({ width: 720, height: 800 });
      await page.getByRole("button", { name: "Settings", exact: true }).click();
      await page.getByRole("button", { name: "Reuse conversations", exact: true }).click();
      await page.getByRole("button", { name: "View examples" }).click();
      await page.getByRole("button", { name: /Copy prompt.*preferences/ }).waitFor();
      await page.mouse.move(0, 0);
    },
  },
  {
    start: "markdown-library",
    file: "extra-settings-command-line-installed.png",
    act: async (page) => {
      await openLibrarySettings(page);
      await page.getByRole("button", { name: "给 Claude Code 安装 Skill" }).click();
      await page.getByText("已安装").waitFor();
      // 移除 takes the place of the button just pressed; the picture shows it at rest.
      await page.mouse.move(0, 0);
    },
  },
  {
    start: "markdown-library",
    file: "extra-settings-command-line-blocked.png",
    prepare: blocked,
    act: async (page) => {
      await openLibrarySettings(page);
      await page.getByText(/不是 Catch 写的或写好后被改过/).waitFor();
    },
  },
  {
    start: "markdown-library",
    file: "extra-settings-command-line-blocked-en.png",
    locale: "en-US",
    prepare: blocked,
    act: async (page) => {
      await page.getByRole("button", { name: "Settings", exact: true }).click();
      await page.getByRole("button", { name: "Reuse conversations", exact: true }).click();
      await page.getByText(/that changed after Catch wrote it/).waitFor();
      await page.getByRole("button", { name: "View examples" }).click();
    },
  },
  {
    start: "markdown-library",
    file: "extra-settings-command-line-unreadable.png",
    prepare: unreadable,
    act: async (page) => {
      await openLibrarySettings(page);
      await page.getByText(/^读不到 /).waitFor();
    },
  },
];
