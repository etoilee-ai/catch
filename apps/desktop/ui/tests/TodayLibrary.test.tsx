import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { libraryListing } from "./support/library";
import { testData } from "./fixture";
import { renderApp } from "./renderApp";
import { createFakeApi } from "./support/fakeApi";

const now = new Date(2026, 10, 17, 15);
const midnight = new Date(2026, 10, 17).getTime();
const data = {
  ...testData,
  projectActivity: [
    {
      project_id: testData.projects[0]!.id,
      agents: [{ agent: "claude-code", by_span: [1], conversations: 1, in_spans: 1 }],
    },
  ],
};
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(now);
});
afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.useRealTimers();
});

it("reads today's files and restores its own position when switching between today and all", async () => {
  const api = createFakeApi(data, {
    markdownLibrary: async () => "/library",
    libraryToday: async () => [["storefront", ["today.md", "second.md"]]],
    libraryFolders: async () => libraryListing(["storefront", "history"]),
    libraryDocuments: async () => ["today.md", "old.md"],
    libraryBody: async (path) => `Body ${path}`,
  });
  renderApp(data, "zh", api, "home");
  const entry = await screen.findByRole("button", { name: "阅读今天的对话" });
  expect(screen.queryByRole("button", { name: "复制今天的对话清单" })).toBeNull();
  fireEvent.click(entry);
  fireEvent.click(await screen.findByRole("button", { name: "today.md" }));
  await screen.findByText("Body storefront/today.md");
  expect(screen.queryByRole("button", { name: "old.md" })).toBeNull();
  expect(document.querySelectorAll(".library-reader > header .more-menu-trigger")).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "今日会话操作" }));
  expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
    "在文件夹中显示",
    "用默认应用打开",
    "复制今天的对话清单",
  ]);
  fireEvent.click(screen.getByRole("menuitem", { name: "在文件夹中显示" }));
  expect(api.callsOf("launchLibraryDocument")).toEqual([["storefront/today.md", true]]);
  expect(api.callsOf("libraryToday")).toContainEqual([midnight]);
  expect(api.callsOf("libraryDocuments")).toHaveLength(0);
  fireEvent.click(screen.getByRole("button", { name: "查看全部会话" }));
  await screen.findByRole("button", { name: "history" });
  const folder = screen.getByRole("button", { name: "storefront" });
  if (folder.getAttribute("aria-expanded") === "false") fireEvent.click(folder);
  fireEvent.click(await screen.findByRole("button", { name: "old.md" }));
  await screen.findByText("Body storefront/old.md");
  expect(screen.queryByRole("button", { name: "今日会话操作" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "只看今天" }));
  await screen.findByText("Body storefront/today.md");
  expect(screen.getByRole("button", { name: "today.md" }).getAttribute("aria-current")).toBe("true");
  expect(screen.queryByRole("button", { name: "old.md" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "second.md" }));
  await screen.findByText("Body storefront/second.md");
  fireEvent.click(screen.getByRole("button", { name: "查看全部会话" }));
  await screen.findByText("Body storefront/old.md");
  fireEvent.click(screen.getByRole("button", { name: "只看今天" }));
  await screen.findByText("Body storefront/second.md");
  fireEvent.click(screen.getByRole("button", { name: "← 返回首页" }));
  await waitFor(() => expect(document.activeElement).toBe(entry));
});

it("hides the home entry when today has no conversations even if historical Markdown exists", async () => {
  const quiet = { ...data, projectActivity: [] };
  const api = createFakeApi(quiet, { markdownLibrary: async () => "/library" });
  renderApp(quiet, "zh", api, "home");
  await screen.findByText("今天还没有对话");
  expect(screen.queryByRole("button", { name: "阅读今天的对话" })).toBeNull();
  expect(screen.queryByRole("button", { name: "复制今天的对话清单" })).toBeNull();
});

it("updates the daily scope at local midnight and keeps the copy action tied to the whole day", async () => {
  const api = createFakeApi(data, {
    markdownLibrary: async () => "/library",
    libraryFolders: async () => libraryListing(["storefront"]),
    libraryToday: async (since) => [["storefront", [since === midnight ? "before.md" : "after.md"]]],
    libraryBody: async (path) => `Body ${path}`,
  });
  renderApp(data, "zh", api, "home");
  fireEvent.click(await screen.findByRole("button", { name: "阅读今天的对话" }));
  fireEvent.click(await screen.findByRole("button", { name: "before.md" }));
  await screen.findByText("Body storefront/before.md");
  act(() => {
    vi.setSystemTime(new Date(2026, 10, 18, 0, 1));
    window.dispatchEvent(new Event("focus"));
  });
  await screen.findByRole("button", { name: "after.md" });
  expect(screen.queryByText("Body storefront/before.md")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "今日会话操作" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "复制今天的对话清单" }));
  await waitFor(() =>
    expect(api.callsOf("todayConversations")).toEqual([[new Date(2026, 10, 18).getTime(), "zh"]]),
  );
});
