import type { LibraryFolders } from "../../src/api";
import { appendFile, mkdir, unlink, writeFile, readFile, readdir, realpath } from "node:fs/promises";
import { basename, dirname, join, relative } from "node:path";
import type { Api } from "../../src/api/api";
import { call, expect, homeDir, startOver, test } from "./test";
import { codexFiles, codexSessions, openStreamingConversation, previewSamples } from "./sample";

async function documents(root: string) {
  const rows = await readdir(root, { recursive: true, withFileTypes: true });
  return Promise.all(
    rows
      .filter((r) => r.isFile() && r.parentPath !== root && r.name.endsWith(".md"))
      .map(async (r) => {
        const path = join(r.parentPath, r.name);
        return [relative(root, path), await readFile(path, "utf8")] as const;
      }),
  ).then((entries) => entries.sort(([a], [b]) => a.localeCompare(b)));
}

test("opens all three scopes and moves the verified conversation files", async ({ page }, info) => {
  await startOver({ start: "markdown-library" });
  const home = await homeDir();
  await page.addInitScript((folder) => {
    (globalThis as unknown as { catchNativeStandIn: Partial<Api> }).catchNativeStandIn = {
      copyText: async (text) => {
        sessionStorage.setItem("project-copy", text);
      },
      launchLibraryDocument: async (...args) => {
        sessionStorage.setItem("document-open", JSON.stringify(args));
      },
      pickDirectory: async () => folder,
      openMarkdown: async (...args) => {
        sessionStorage.setItem("markdown-open", JSON.stringify(args));
      },
    };
  }, home);
  await page.goto("/");
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await page.getByRole("button", { name: "会话复用", exact: true }).click();
  const open = page.getByRole("button", { name: /在(?: Finder |文件资源管理器)中打开会话库/ });
  const path = page.locator(".markdown-location-path");
  await expect.poll(async () => (await open.locator("svg").boundingBox())?.width).toBe(14);
  await expect(open).toHaveCSS("border-top-color", "rgba(0, 0, 0, 0)");
  await expect(path).toHaveText(/Catch Sessions$/);
  await expect(path).not.toHaveText(/snapshot|private|var[/]/);
  const automatic = page.getByRole("switch", { name: "自动更新" });
  await expect(automatic).toBeChecked();
  await automatic.click();
  await expect(automatic).not.toBeChecked();
  await expect(page.getByText("已暂停，已有文件仍可阅读")).toBeVisible();
  await page.getByRole("button", { name: "阅读会话库" }).click();
  await expect(page.locator(".library-tree button[aria-expanded]").first()).toBeVisible();
  const { folders: folderRows } = (await call("libraryFolders", { project: null })) as LibraryFolders;
  const allFolders = folderRows.map((folder) => folder.path);
  expect(allFolders.length).toBeGreaterThan(1);
  await expect(page.locator(".library-tree button[aria-expanded]")).toHaveCount(allFolders.length);
  await page.locator(".library-reader").getByRole("button", { name: /返回/ }).click();
  await expect(page.getByRole("heading", { name: "会话复用" })).toBeVisible();
  await automatic.click();
  await expect(automatic).toBeChecked();
  await expect(page.getByText("已同步", { exact: true })).toBeVisible();
  await page.screenshot({ path: info.outputPath("settings.png") });
  await open.click();
  const opened = () =>
    page.evaluate(() => JSON.parse(sessionStorage.getItem("markdown-open") ?? "null") as unknown);
  await expect.poll(opened).toEqual([null, null, null]);
  const origin = (await call("markdownLibrary")) as string;
  expect(origin).toBe(join(await realpath(join(home, "..")), "store", "Catch Sessions"));
  const before = await documents(origin);
  expect(before.length).toBeGreaterThan(1);
  await page.getByRole("button", { name: "会话库位置操作" }).click();
  await page.getByRole("menuitem", { name: "更改位置…" }).click();
  await page.getByRole("button", { name: "迁移会话库" }).click();
  await expect(open).toHaveAttribute("aria-description", join(await realpath(home), "Catch Sessions"));
  expect(await documents(join(home, "Catch Sessions"))).toEqual(before);
  expect(await documents(origin)).toEqual([]);
  const nginx = before.find(([, text]) => text.includes(previewSamples.nginxPrompt));
  expect(nginx).toBeDefined();
  const output = join(home, "Catch Sessions", nginx![0]);
  const note = "Verify the new Markdown library location.";
  const record = {
    type: "event_msg",
    timestamp: "2026-11-18T10:00:00Z",
    payload: { type: "user_message", message: note },
  };
  await appendFile(join(home, codexFiles.nginx), JSON.stringify(record) + "\n");
  await expect.poll(() => readFile(output, "utf8"), { timeout: 45000 }).toContain(note);
  expect(await documents(origin)).toEqual([]);
  await page.goto("/");
  await page
    .getByRole("navigation", { name: "页面" })
    .getByRole("button", { name: previewSamples.researchProject, exact: true })
    .click();
  const entry = page.getByRole("button", { name: "阅读会话库" });
  const folder = page.getByRole("menuitem", { name: "打开会话文件夹" });
  await expect(page.getByRole("button", { name: "复制上下文", exact: true })).toHaveCount(0);
  await expect(folder).toHaveCount(0);
  await expect(page.getByRole("button", { name: "项目操作" })).toHaveCount(0);
  await entry.hover();
  await expect(page.getByRole("tooltip").filter({ hasText: "阅读会话库" })).toBeInViewport({
    ratio: 1,
  });
  await page.screenshot({ path: info.outputPath("project.png") });
  await entry.press("Enter");
  const reader = page.locator(".library-reader");
  await expect(reader.locator(".library-tree").getByRole("button", { expanded: true })).toBeVisible();
  await expect(reader.locator(".library-tree button[aria-expanded]")).toHaveCount(1);
  await expect(reader.locator(".library-tree button[aria-expanded]")).toContainText(
    previewSamples.researchProject,
  );
  await reader.getByRole("textbox", { name: "筛选标题或文件名" }).fill(".md");
  await expect(reader.locator(".library-tree button[aria-expanded]")).toHaveCount(1);
  await reader.getByRole("textbox", { name: "筛选标题或文件名" }).clear();
  const document = reader.locator(".library-leaf").first();
  await document.click();
  await expect(document).toHaveAttribute("aria-current", "true");
  await expect(reader.locator(".library-prose")).not.toBeEmpty();
  await page.screenshot({ path: info.outputPath("project-library-reader.png") });
  const projectMenu = reader.getByRole("button", { name: "项目会话文件操作" });
  await expect(reader.getByRole("button", { name: "复制项目上下文", exact: true })).toHaveCount(0);
  await expect(reader.locator("header .more-menu-trigger")).toHaveCount(1);
  const selected = await reader.locator(".library-filebar span[title]").getAttribute("title");
  for (const [name, reveal] of [
    ["在文件夹中显示", true],
    ["用默认应用打开", false],
  ] as const) {
    await projectMenu.press("Enter");
    await expect(page.getByRole("menuitem", { name: "在文件夹中显示" })).toBeFocused();
    await page.getByRole("menuitem", { name }).click();
    await expect
      .poll(() => page.evaluate(() => sessionStorage.getItem("document-open")))
      .toBe(JSON.stringify([selected, reveal]));
  }
  await projectMenu.press("Enter");
  await expect(
    page.locator('[role="separator"] + [role="menuitem"]', { hasText: "复制项目上下文" }),
  ).toBeVisible();
  await page.keyboard.press("ArrowUp");
  await expect(folder).toBeFocused();
  await folder.click();
  await expect.poll(opened).toEqual([join(home, "notes/research"), null, null]);
  await projectMenu.click();
  await page.getByRole("menuitem", { name: "复制项目上下文" }).click();
  await expect
    .poll(() => page.evaluate(() => sessionStorage.getItem("project-copy")))
    .toContain(previewSamples.researchProject);
  await page.getByRole("button", { name: "关闭复制提示" }).click();
  await expect(projectMenu).toBeFocused();
  await reader.getByRole("button", { name: `← 返回 ${previewSamples.researchProject}` }).click();
  await expect(entry).toBeFocused();
  await openStreamingConversation(page);
  const file = page.getByRole("menuitem", { name: "打开 Markdown" });
  await expect(file).toHaveCount(0);
  await expect(page.getByRole("button", { name: "会话操作" })).toHaveCount(0);
  await page.screenshot({ path: info.outputPath("conversation.png") });
  await page.getByRole("button", { name: "阅读会话库" }).click();
  const [, selectedPath] = (await call("libraryConversation", {
    agent: "codex",
    sessionId: codexSessions.streaming,
  })) as [string, string];
  const selectedFile = page.getByRole("button", { name: selectedPath.split("/").at(-1)!, exact: true });
  await expect(selectedFile).toHaveAttribute("aria-current", "true");
  await expect.poll(() => page.locator(".library-tree button[aria-expanded]").count()).toBeGreaterThan(1);
  await expect(page.locator(".library-prose")).not.toBeEmpty();
  await page.screenshot({ path: info.outputPath("conversation-library-reader.png") });
  await page.getByRole("button", { name: "← 返回全部项目" }).click();
  await expect(page.getByRole("button", { name: "阅读会话库" })).toBeFocused();
  await expect(page.getByRole("region", { name: "对话" })).toBeVisible();
});

test("scrolls the requested conversation file into view in a long project folder", async ({ page }) => {
  await startOver({ start: "markdown-library" });
  const root = (await call("markdownLibrary")) as string;
  const [, libraryPath] = (await call("libraryConversation", {
    agent: "codex",
    sessionId: codexSessions.streaming,
  })) as [string, string];
  const folder = libraryPath.split("/")[0]!;
  await Promise.all(
    Array.from({ length: 60 }, (_, i) => writeFile(join(root, folder, `000-note-${i}.md`), "")),
  );
  await page.goto("/");
  await openStreamingConversation(page);
  await page.getByRole("button", { name: "阅读会话库" }).click();
  const selected = page.locator(".library-leaf[aria-current]");
  await expect(selected).toHaveAttribute("aria-label", libraryPath.split("/")[1]!);
  await expect(selected).toBeInViewport();
});

test("hides unregistered Markdown and refreshes an annotated conversation", async ({ page }, info) => {
  await startOver({ start: "markdown-library" });
  const root = (await call("markdownLibrary")) as string;
  const entries = await documents(root);
  const longest = entries.reduce((first, second) => (first[1].length > second[1].length ? first : second));
  const folderName = dirname(longest[0]);
  const folder = join(root, folderName);
  for (let batch = 0; batch < 10; batch++) {
    await Promise.all(
      Array.from({ length: 100 }, (_, i) => writeFile(join(folder, `note-${batch * 100 + i}.md`), "")),
    );
  }
  const text = longest[1];
  const file = join(root, longest[0]);
  const extraFolder = join(root, "Reader measurements");
  await mkdir(extraFolder);
  await writeFile(join(extraFolder, "conversation.md"), text);
  await page.goto("/");
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await page.getByRole("button", { name: "会话复用", exact: true }).click();
  const browse = page.getByRole("button", { name: "阅读会话库" });
  await expect(browse).toBeVisible();
  const start = performance.now();
  await browse.click();
  const project = page
    .locator(".library-tree button[aria-expanded]")
    .filter({ hasText: folderName.slice(0, folderName.lastIndexOf(" - ")) });
  await expect(project).toBeVisible();
  await expect(page.getByRole("button", { name: /Reader measurements/ })).toHaveCount(0);
  const opened = performance.now();
  await project.click();
  const leaf = page.getByRole("button", { name: basename(file), exact: true });
  await expect(leaf).toBeVisible();
  await expect(page.locator('.library-leaf[title^="note-"]')).toHaveCount(0);
  await expect
    .poll(async () => ((await call("libraryDocuments", { folder: folderName })) as string[]).sort())
    .toEqual(
      entries
        .filter(([path]) => dirname(path) === folderName)
        .map(([path]) => basename(path))
        .sort(),
    );
  await expect(call("libraryBody", { relative: `${folderName}/note-0.md` })).rejects.toThrow(
    "conversation unavailable",
  );
  const expanded = performance.now();
  await leaf.click();
  const prose = page.locator(".library-prose");
  await expect(prose.locator(".library-message").first()).toBeVisible();
  await expect(page.locator(".library-filebar span[title]")).toBeVisible();
  const switched = performance.now();
  const annotation = "External annotation for the reader.";
  await appendFile(file, "\n\n" + annotation + "\n");
  const refresh = performance.now();
  await expect(prose.getByText(annotation)).toBeVisible();
  await info.attach("reader-timings", {
    body: JSON.stringify({
      unregisteredFiles: 1001,
      bytes: Buffer.byteLength(text),
      openMs: opened - start,
      expandMs: expanded - opened,
      switchMs: switched - expanded,
      refreshMs: performance.now() - refresh,
    }),
    contentType: "application/json",
  });
  expect(await readFile(file, "utf8")).toBe(text + "\n\n" + annotation + "\n");
  await unlink(file);
  await expect(page.locator(".library-update-failure")).toContainText("自动更新失败，仍显示上次读取的内容", {
    timeout: 15000,
  });
  await expect(prose.getByText(annotation)).toBeVisible();
});
