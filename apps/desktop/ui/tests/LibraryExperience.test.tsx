import { libraryListing } from "./support/library";
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import type { Api } from "../src/api/api";
import { testData } from "./fixture";
import { openLibrarySettings, renderApp } from "./renderApp";
import { createFakeApi } from "./support/fakeApi";
import { expectTechnicalDetails } from "./support/technicalDetails";

afterEach(cleanup);

async function browse(overrides: Partial<Api> = {}) {
  const api = createFakeApi(testData, {
    markdownLibrary: async () => "/library",
    libraryFolders: async () => libraryListing(["project"], null),
    libraryDocuments: async () => ["notes.md"],
    libraryBody: async () => "Saved conversation",
    ...overrides,
  });
  renderApp(testData, "zh", api);
  openLibrarySettings();
  fireEvent.click(await screen.findByRole("button", { name: "阅读会话库" }));
  return api;
}

it("clears a filename filter without losing the selected document and supports Escape", async () => {
  await browse();
  fireEvent.click(await screen.findByRole("button", { name: "project" }));
  fireEvent.click(await screen.findByRole("button", { name: "notes.md" }));
  expect(await screen.findByText("Saved conversation")).toBeTruthy();
  const filter = screen.getByRole("textbox", { name: "筛选标题或文件名" });
  fireEvent.change(filter, { target: { value: "133" } });
  expect(await screen.findByText("没有匹配的会话文件")).toBeTruthy();
  expect(screen.getByText("Saved conversation")).toBeTruthy();
  fireEvent.click(screen.getAllByRole("button", { name: "清除筛选" }).at(-1)!);
  expect(await screen.findByRole("button", { name: "notes.md" })).toBeTruthy();
  expect(document.activeElement).toBe(filter);
  fireEvent.change(filter, { target: { value: "133" } });
  fireEvent.keyDown(filter, { key: "Escape" });
  expect((filter as HTMLInputElement).value).toBe("");
});

it("distinguishes an empty library and waits for folder reads before showing an invitation", async () => {
  let finish!: (folders: Awaited<ReturnType<Api["libraryFolders"]>>) => void;
  await browse({ libraryFolders: () => new Promise((resolve) => (finish = resolve)) });
  expect(screen.queryByText("选择文件开始阅读")).toBeNull();
  expect(screen.queryByText("还没有会话文件")).toBeNull();
  expect(screen.getByRole("list", { name: "正在读取文件列表" })).toBeTruthy();
  finish(libraryListing([], null));
  expect(await screen.findByText("还没有会话文件")).toBeTruthy();
  expect(screen.queryByText("没有匹配的会话文件")).toBeNull();
});

it("keeps readable content when refresh fails and recovers with a retry", async () => {
  const body = vi
    .fn<Api["libraryBody"]>()
    .mockResolvedValueOnce("Saved conversation")
    .mockRejectedValue({ kind: "failed", message: "Permission denied (os error 13)", retryable: true });
  await browse({ libraryBody: body });
  fireEvent.click(await screen.findByRole("button", { name: "project" }));
  fireEvent.click(await screen.findByRole("button", { name: "notes.md" }));
  expect(await screen.findByText("Saved conversation")).toBeTruthy();
  fireEvent.focus(window);
  expect(screen.queryByRole("button", { name: "刷新" })).toBeNull();
  expect(await screen.findByText("自动更新失败，仍显示上次读取的内容")).toBeTruthy();
  expect(screen.getByText("Saved conversation")).toBeTruthy();
  expectTechnicalDetails("Permission denied (os error 13)");
  body.mockResolvedValue("Updated conversation");
  fireEvent.click(screen.getByRole("button", { name: "重试" }));
  expect(await screen.findByText("Updated conversation")).toBeTruthy();
  await waitFor(() => expect(screen.queryByText("自动更新失败，仍显示上次读取的内容")).toBeNull());
});

it("keeps a failed folder update recoverable when its cached filenames do not match the filter", async () => {
  const documents = vi
    .fn<Api["libraryDocuments"]>()
    .mockResolvedValueOnce(["notes.md"])
    .mockRejectedValue({ kind: "failed", message: "Permission denied (os error 13)", retryable: true });
  await browse({ libraryDocuments: documents });
  fireEvent.click(await screen.findByRole("button", { name: "project" }));
  expect(await screen.findByRole("button", { name: "notes.md" })).toBeTruthy();
  fireEvent.focus(window);
  expect(await screen.findByText("自动更新失败，仍显示上次读取的内容")).toBeTruthy();
  fireEvent.change(screen.getByRole("textbox", { name: "筛选标题或文件名" }), { target: { value: "133" } });
  expect(screen.getByRole("button", { name: "重试" })).toBeTruthy();
  documents.mockResolvedValue(["133.md"]);
  fireEvent.click(screen.getByRole("button", { name: "重试" }));
  expect(await screen.findByRole("button", { name: "133.md" })).toBeTruthy();
  await waitFor(() => expect(screen.queryByText("自动更新失败，仍显示上次读取的内容")).toBeNull());
});

it("finds a conversation by title or filename and follows its identity across a rename", async () => {
  let name = "Undated 01a26871 - abcdef123456.md";
  let title = "修复 / 目录";
  await browse({
    libraryFolders: async () => ({
      ...libraryListing(["project"]),
      files: { ["project/" + name]: ["same-conversation", title] },
    }),
    libraryDocuments: async () => [name],
    libraryBody: async (path) => "Reading " + path,
  });
  fireEvent.click(await screen.findByRole("button", { name: "project" }));
  const input = screen.getByRole("textbox", { name: "筛选标题或文件名" });
  for (const query of ["修复 /", "01a26871", ""]) {
    fireEvent.change(input, { target: { value: query } });
    expect((await screen.findByRole("button", { name })).textContent).toContain(title);
  }
  fireEvent.click(screen.getByRole("button", { name }));
  await screen.findByText("Reading project/" + name);
  expect(document.querySelector(".library-filebar span[title]")?.textContent).toBe(title);
  const prose = document.querySelector(".library-prose")!;
  prose.scrollTop = 156;
  fireEvent.scroll(prose);
  name = "2026-12-12 会话库.md";
  title = "会话库";
  fireEvent.focus(window);
  await screen.findByText("Reading project/" + name);
  expect((await screen.findByRole("button", { name })).getAttribute("aria-current")).toBe("true");
  expect(document.querySelector(".library-filebar span[title]")?.textContent).toBe(title);
  expect(document.querySelector(".library-prose")?.scrollTop).toBe(156);
});
