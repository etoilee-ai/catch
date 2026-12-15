import { libraryListing } from "./support/library";
import { afterEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import type { Api } from "../src/api/api";
import { testData } from "./fixture";
import { openLibrarySettings, openProject, renderApp } from "./renderApp";
import { createFakeApi } from "./support/fakeApi";
import { expectTechnicalDetails } from "./support/technicalDetails";

afterEach(cleanup);

it("opens the project reader directly and keeps project actions in its header menu", async () => {
  const project = "/Users/dev/work/storefront";
  const api = createFakeApi(
    { ...testData, projectContext: { markdown: "Project context", masked: 2 } },
    {
      markdownLibrary: async () => "/library",
      libraryFolders: async () => libraryListing([], null),
    },
  );
  renderApp(testData, "zh", api);
  await openProject("storefront");
  const entry = await screen.findByRole("button", { name: "阅读会话库" });
  expect(screen.queryByRole("button", { name: "项目操作" })).toBeNull();
  entry.focus();
  fireEvent.click(entry);
  expect(screen.queryByRole("button", { name: "复制项目上下文" })).toBeNull();
  const menu = await screen.findByRole("button", { name: "项目会话文件操作" });
  fireEvent.click(menu);
  fireEvent.click(await screen.findByRole("menuitem", { name: "复制项目上下文" }));
  expect(await screen.findByText("已打码 2 处，粘贴前请检查")).toBeTruthy();
  expect(api.callsOf("projectContext")).toEqual([[project, "zh"]]);
  expect(api.callsOf("copyText")).toEqual([["Project context"]]);
  fireEvent.click(screen.getByRole("button", { name: "关闭复制提示" }));
  expect(document.activeElement).toBe(menu);
  fireEvent.click(menu);
  fireEvent.click(await screen.findByRole("menuitem", { name: "打开会话文件夹" }));
  await waitFor(() => expect(api.callsOf("openMarkdown")).toEqual([[project, null, null]]));
  fireEvent.click(screen.getByRole("button", { name: "← 返回 storefront" }));
  await waitFor(() => expect(document.activeElement).toBe(entry));
});

it("blocks repeated folder opens and lets the reader retry a failed project action", async () => {
  let reject!: (error: unknown) => void;
  const open = vi
    .fn<Api["openMarkdown"]>()
    .mockImplementationOnce(
      () =>
        new Promise((_, fail) => {
          reject = fail;
        }),
    )
    .mockResolvedValue(undefined);
  const api = createFakeApi(testData, {
    markdownLibrary: async () => "/library",
    libraryFolders: async () => libraryListing([], null),
    openMarkdown: open,
  });
  renderApp(testData, "zh", api);
  await openProject("storefront");
  fireEvent.click(await screen.findByRole("button", { name: "阅读会话库" }));
  const menu = await screen.findByRole("button", { name: "项目会话文件操作" });
  fireEvent.click(menu);
  fireEvent.click(await screen.findByRole("menuitem", { name: "打开会话文件夹" }));
  await waitFor(() => expect(menu.getAttribute("aria-busy")).toBe("true"));
  fireEvent.click(menu);
  expect(open).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole("menuitem")).toBeNull();
  await act(async () => reject({ kind: "failed", message: "folder permission denied", retryable: true }));
  expect(await screen.findByText(/没能完成会话库操作/)).toBeTruthy();
  expectTechnicalDetails("folder permission denied");
  fireEvent.click(menu);
  fireEvent.click(await screen.findByRole("menuitem", { name: "打开会话文件夹" }));
  await waitFor(() => expect(open).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(screen.queryByText(/没能完成会话库操作/)).toBeNull());
});

it("keeps the original library visible when the user cancels or a move fails", async () => {
  const move = vi.fn<(parent: string) => Promise<string>>(async () => {
    throw { kind: "failed", message: "destination exists", retryable: false };
  });
  const api = createFakeApi(testData, {
    markdownLibrary: async () => "/before",
    pickDirectory: async () => "/after",
    moveMarkdownLibrary: move,
  });
  renderApp(testData, "zh", api);
  openLibrarySettings();
  const menu = await screen.findByRole("button", { name: "会话库位置操作" });
  fireEvent.click(menu);
  fireEvent.click(await screen.findByRole("menuitem", { name: "更改位置…" }));
  fireEvent.click(await screen.findByRole("button", { name: "取消" }));
  expect(move).not.toHaveBeenCalled();
  fireEvent.click(menu);
  fireEvent.click(await screen.findByRole("menuitem", { name: "更改位置…" }));
  fireEvent.click(await screen.findByRole("button", { name: "迁移会话库" }));
  expect(await screen.findByText(/没能完成会话库操作/)).toBeTruthy();
  expect(screen.getByText("/before")).toBeTruthy();
  expect(move).toHaveBeenCalledWith("/after");
});

it.each([
  ["/Users/person/Library/Application Support/Catch/library", "…/Catch/library"],
  [String.raw`C:\Users\person\Documents\Catch\Sessions`, String.raw`…\Catch\Sessions`],
])("keeps the folder name visible and the entire location accessible for %s", async (full, short) => {
  const launch = vi.fn<Api["openMarkdown"]>().mockResolvedValue(undefined);
  const api = createFakeApi(testData, { markdownLibrary: async () => full, openMarkdown: launch });
  renderApp(testData, "zh", api);
  openLibrarySettings();
  const open = await screen.findByRole("button", { name: "在 Finder 中打开会话库" });
  expect(open.textContent).toBe("");
  expect(screen.getByText(short).getAttribute("title")).toBe(full);
  expect(open.getAttribute("aria-describedby")).toBeTruthy();
  fireEvent.click(open);
  expect(launch).toHaveBeenCalledWith(null, null, null);
  expect(open.getAttribute("aria-description")).toBe(full);
});

it("reads the selected disk document then returns to library settings", async () => {
  const body = vi.fn<Api["libraryBody"]>().mockResolvedValue("# Notes\n\nHandwritten comment");
  const api = createFakeApi(testData, {
    markdownLibrary: async () => "/notes",
    libraryFolders: async () => libraryListing(["project"], null),
    libraryDocuments: async () => ["review.md"],
    libraryBody: body,
  });
  renderApp(testData, "zh", api);
  openLibrarySettings();
  const browse = await screen.findByRole("button", { name: "阅读会话库" });
  browse.focus();
  fireEvent.click(browse);
  fireEvent.click(await screen.findByRole("button", { name: /project/ }));
  expect(body).not.toHaveBeenCalled();
  fireEvent.click(await screen.findByRole("button", { name: "review.md" }));
  expect(await screen.findByText("Handwritten comment")).toBeTruthy();
  expect(body).toHaveBeenCalledWith("project/review.md");
  fireEvent.click(screen.getByRole("button", { name: "← 返回设置" }));
  expect(await screen.findByRole("button", { name: "阅读会话库" })).toBe(browse);
});

it("scopes the project reader, restores its file and keeps settings browsing all projects", async () => {
  const folders = vi.fn<Api["libraryFolders"]>(async (project) =>
    project === "/Users/dev/work/storefront"
      ? libraryListing(["storefront"], "storefront")
      : libraryListing(["storefront", "mobile"], null),
  );
  const api = createFakeApi(testData, {
    markdownLibrary: async () => "/project-library",
    libraryFolders: folders,
    libraryDocuments: async (folder) => (folder === "mobile" ? ["notes.md"] : ["one.md", "two.md"]),
    libraryBody: async (path) => path + " text",
  });
  renderApp(testData, "zh", api);
  await openProject("storefront");
  const menu = await screen.findByRole("button", { name: "阅读会话库" });
  fireEvent.click(menu);
  fireEvent.click(await screen.findByRole("button", { name: "two.md" }));
  expect(await screen.findByText("storefront/two.md text")).toBeTruthy();
  expect(folders).toHaveBeenCalledWith("/Users/dev/work/storefront");
  expect(screen.queryByRole("button", { name: /mobile/ })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "← 返回 storefront" }));
  await waitFor(() => expect(document.activeElement).toBe(menu));
  fireEvent.click(menu);
  expect(await screen.findByText("storefront/two.md text")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "← 返回 storefront" }));
  openLibrarySettings();
  fireEvent.click(await screen.findByRole("button", { name: "阅读会话库" }));
  fireEvent.click(await screen.findByRole("button", { name: /mobile/ }));
  expect(folders).toHaveBeenCalledWith(null);
  fireEvent.click(await screen.findByRole("button", { name: "notes.md" }));
  expect(await screen.findByText("mobile/notes.md text")).toBeTruthy();
});

it("can read a generated conversation while the remaining history is being written", async () => {
  const api = createFakeApi(testData, {
    markdownLibrary: async () => "/notes",
    markdownGeneration: async () => ({ kind: "generating", checked: 1, total: 8 }),
    libraryFolders: async () => libraryListing(["project"], null),
    libraryDocuments: async () => ["first.md"],
    libraryBody: async () => "First available conversation",
  });
  renderApp(testData, "zh", api);
  openLibrarySettings();
  expect(await screen.findByText("正在生成会话文件，已检查 1 / 8 个会话")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "阅读会话库" }));
  fireEvent.click(await screen.findByRole("button", { name: "project" }));
  fireEvent.click(await screen.findByRole("button", { name: "first.md" }));
  expect(await screen.findByText("First available conversation")).toBeTruthy();
});
