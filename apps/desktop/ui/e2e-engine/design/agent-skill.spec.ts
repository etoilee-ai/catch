// The agent Skill in 设置 → 会话复用 on the real engine (ADR-0015 §6): the rows read each agent's folder
// in the server's home, and installing or removing writes there and nowhere else.
import { mkdir, readdir, readFile, rename, rmdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import type { Page } from "@playwright/test";
import type { LibraryFolders } from "../../src/api";
import { settled } from "../support/settle";
import { call, control, expect, homeDir, startOver, test } from "./test";

async function openCommandLine(page: Page) {
  await page.goto("/");
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await page.getByRole("button", { name: "会话复用", exact: true }).click();
  await settled(page);
  return page.getByRole("list", { name: "Agent Skill" });
}

async function command() {
  return ((await call("agentSkills")) as { command: string }).command;
}

test.beforeEach(async ({ page }) => {
  await startOver({ start: "markdown-library" });
  await page.addInitScript(() => {
    Object.assign(globalThis, {
      catchNativeStandIn: { copyText: async (text: string) => sessionStorage.setItem("example", text) },
    });
  });
});

test("the Markdown example works before installing the Skill", async ({ page }) => {
  const card = await openCommandLine(page);
  await expect(page.getByRole("button", { name: "阅读会话库" })).toHaveText("阅读会话库");
  const show = page.getByRole("button", { name: "查看使用示例" });
  await show.press("Enter");
  const examples = page.getByRole("region", { name: "使用示例" });
  const copies = examples.getByRole("button", { name: /^复制提问/ });
  await expect(copies).toHaveCount(3);
  const picker = examples.getByRole("combobox", { name: "选择项目" });
  await expect(picker).toBeVisible();
  const original = await picker.inputValue();
  const [selected] = await picker.selectOption({ index: 1 });
  expect(selected).not.toBe(original);
  const { projects, folders } = (await call("libraryFolders", { project: null })) as LibraryFolders;
  const name = projects.find((p) => p.summary.id === selected)?.summary.name;
  const paths = folders.filter((f) => f.project_id === selected).map((f) => f.path);
  expect(paths.length).toBeGreaterThan(0);
  await expect(examples.getByText(`「${name}」项目`)).toHaveCount(3);
  const root = JSON.stringify(await call("markdownLibrary"));
  for (const [index, topic] of ["工作习惯", "目前进展", "重要决策"].entries()) {
    const copy = copies.nth(index);
    await copy.click();
    await expect(copy).toHaveText("已复制");
    const prompt = await page.evaluate(() => sessionStorage.getItem("example"));
    expect(prompt?.split("\n\n")[0]).toContain(topic);
    expect(prompt?.split("\n\n")[0]).toContain(`「${name}」项目`);
    expect(prompt).toContain(JSON.stringify(paths));
    for (const folder of folders.filter((f) => f.project_id !== selected)) {
      expect(prompt).not.toContain(JSON.stringify(folder.path));
    }
    expect(prompt).toContain(root);
    expect(prompt).toContain("AGENTS.md");
  }
  await expect(page.getByText(/终端命令|PATH/)).toHaveCount(0);
  await page.setViewportSize({ width: 720, height: 640 });
  await expect
    .poll(() =>
      examples.evaluate((element) => {
        const box = element as unknown as { scrollWidth: number; clientWidth: number };
        return box.scrollWidth <= box.clientWidth;
      }),
    )
    .toBe(true);
  await page.getByRole("button", { name: "收起使用示例" }).press("Space");
  await expect(examples).toHaveCount(0);
  await expect(show).toBeFocused();
  await expect(card.getByText("未安装")).toHaveCount(2);
});

test("installs Claude Code's Skill into its folder and removes only that folder", async ({ page }) => {
  const card = await openCommandLine(page);
  const name = await command();
  const skills = join(await homeDir(), ".claude", "skills");
  const row = card.locator(":scope > li").filter({ hasText: "Claude Code" });
  await expect(row.getByText("未安装")).toBeVisible();
  await expect(row.getByText(`~/.claude/skills/${name}`)).toBeVisible();

  await row.getByRole("button", { name: "给 Claude Code 安装 Skill" }).click();
  await expect(row.getByText("已安装")).toBeVisible();
  expect((await readdir(join(skills, name))).sort()).toEqual([".catch-skill.json", "SKILL.md"]);

  const skill = await readFile(join(skills, name, "SKILL.md"), "utf8");
  const root = (await call("markdownLibrary")) as string;
  expect(skill).toContain(JSON.stringify(root));
  expect(skill).toContain("AGENTS.md");
  expect(skill).not.toContain("PATH");
  expect(await readFile(join(root, "AGENTS.md"), "utf8")).toContain("line number");
  const moved = await call("moveMarkdownLibrary", { parent: await homeDir() });
  expect(await readFile(join(skills, name, "SKILL.md"), "utf8")).toContain(JSON.stringify(moved));

  // The user's own Skills beside it stay as they are.
  await mkdir(join(skills, "theirs"));
  await row.getByRole("button", { name: "移除 Claude Code 的 Skill" }).click();
  await expect(row.getByText("未安装")).toBeVisible();
  expect(await readdir(skills)).toEqual(["theirs"]);
});

test("leaves a folder Catch did not write and waits for an agent that has not run", async ({ page }) => {
  const home = await homeDir();
  await openCommandLine(page);
  const name = await command();
  await mkdir(join(home, ".claude", "skills", name), { recursive: true });
  await writeFile(join(home, ".claude", "skills", name, "SKILL.md"), "the user's own\n");
  await rename(join(home, ".codex"), join(home, ".codex-elsewhere"));
  const card = await openCommandLine(page);

  const claude = card.locator(":scope > li").filter({ hasText: "Claude Code" });
  await expect(claude.getByText(/不是 Catch 写的或写好后被改过/)).toBeVisible();
  await expect(claude.getByRole("button", { name: /安装/ })).toHaveCount(0);

  const codex = card.locator(":scope > li").filter({ hasText: "Codex" });
  const install = codex.getByRole("button", { name: "给 Codex 安装 Skill" });
  await expect(install).toBeDisabled();
  await install.hover();
  await expect(install).toHaveCSS("cursor", "default");
  await expect(codex.getByText("这台电脑上还没有 Codex 的配置目录，先运行一次 Codex 再安装")).toBeVisible();
});

test("an install that is still running takes no second press, then shows its result", async ({ page }) => {
  await control({ method: "installAgentSkill", hold: true });
  const card = await openCommandLine(page);
  const install = card.getByRole("button", { name: "给 Codex 安装 Skill" });
  await install.click();
  await expect(install).toHaveAttribute("aria-busy", "true");
  await expect(install).toHaveAttribute("aria-disabled", "true");
  await control({ method: "installAgentSkill" });
  await expect(card.locator(":scope > li").filter({ hasText: "Codex" }).getByText("已安装")).toBeVisible();
});

test("a folder that cannot be read keeps its own row from changing and leaves the others", async ({
  page,
}) => {
  const home = await homeDir();
  await openCommandLine(page);
  const name = await command();
  // A marker that cannot be read as a file, as one the user may not read would be.
  const marker = join(home, ".claude", "skills", name, ".catch-skill.json");
  await mkdir(marker, { recursive: true });
  const card = await openCommandLine(page);

  const claude = card.locator(":scope > li").filter({ hasText: "Claude Code" });
  await expect(claude.getByText(/^读不到 .*catch-skill\.json，Catch 不会改动这个文件夹/)).toBeVisible();
  await expect(claude.getByRole("button", { name: /安装|移除|更新/ })).toHaveCount(0);
  const codex = card.locator(":scope > li").filter({ hasText: "Codex" });
  await codex.getByRole("button", { name: "给 Codex 安装 Skill" }).click();
  await expect(codex.getByText("已安装")).toBeVisible();

  // Let the install's sync finish re-reading both rows before testing the manual retry.
  await settled(page);
  const retry = claude.getByRole("button", { name: "重新读取 Claude Code 的 Skill" });
  await expect(retry).toBeEnabled();
  await rmdir(marker);
  await retry.click();
  await expect(claude.getByText("这里已有一个", { exact: false })).toBeVisible();
});

test("an offline library keeps the configured location and Skill removal, but no copy or install", async ({
  page,
}) => {
  const card = await openCommandLine(page);
  const root = (await call("markdownLibrary")) as string;
  await card.getByRole("button", { name: "给 Codex 安装 Skill" }).click();
  await expect(card.getByText("已安装")).toBeVisible();
  await rename(root, root + ".offline");
  try {
    await openCommandLine(page);
    await page.getByRole("button", { name: "查看使用示例" }).click();
    await expect(page.getByText(/无法读取会话库或 AGENTS/)).toBeVisible();
    await expect(page.locator(".markdown-location-path")).toHaveAttribute("title", root);
    await expect(page.getByRole("button", { name: /^复制提问/ })).toHaveCount(0);
    await expect(card.getByRole("button", { name: "给 Claude Code 安装 Skill" })).toBeDisabled();
    await card.getByRole("button", { name: "移除 Codex 的 Skill" }).click();
    await expect(card.getByText("未安装")).toHaveCount(2);
  } finally {
    await rename(root + ".offline", root);
  }
});
