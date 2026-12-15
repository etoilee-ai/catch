import { libraryListing } from "./support/library";
import { afterEach, expect, it } from "vitest";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { testData } from "./fixture";
import { openLibrarySettings, renderApp } from "./renderApp";
import { createFakeApi } from "./support/fakeApi";

afterEach(cleanup);

it.each(["projects"] as const)(
  "keeps the %s library entry available when the project list is empty",
  async (start) => {
    const data = { ...testData, projects: [], sessions: [], artifacts: [] };
    const api = createFakeApi(data, {
      markdownLibrary: async () => "/library",
      libraryFolders: async () => libraryListing(["saved-project"], null),
    });
    renderApp(data, "zh", api, start);
    fireEvent.click(await screen.findByRole("button", { name: "阅读会话库" }));
    expect(await screen.findByRole("button", { name: "saved-project" })).toBeTruthy();
  },
);

it.each(["projects"] as const)(
  "opens every project from the %s reading entry and restores focus",
  async (start) => {
    const api = createFakeApi(testData, {
      markdownLibrary: async () => "/library",
      libraryFolders: async () => libraryListing(["storefront", "mobile"], null),
      libraryDocuments: async () => ["one.md"],
    });
    renderApp(testData, "zh", api, start);
    const entry = await screen.findByRole("button", { name: "阅读会话库" });
    expect(entry.textContent).toBe("");
    fireEvent.click(entry);
    await screen.findByRole("button", { name: "mobile" });
    expect(api.callsOf("libraryFolders")).toContainEqual([null]);
    fireEvent.click(screen.getByRole("button", { name: "← 返回全部项目" }));
    await waitFor(() => expect(document.activeElement).toBe(entry));
  },
);

it("locates the current conversation from all projects while keeping every project available", async () => {
  const api = createFakeApi(testData, {
    markdownLibrary: async () => "/library",
    libraryFolders: async () => libraryListing(["storefront", "mobile"], null),
    libraryDocuments: async () => ["one.md"],
    libraryConversation: async () => ["/Users/dev/work/storefront", "storefront/one.md"],
    libraryBody: async () => "Current conversation text",
  });
  renderApp(testData, "zh", api);
  fireEvent.click(await screen.findByRole("button", { name: /^登录页在 Safari/ }));
  await screen.findByRole("region", { name: "对话" });
  expect(screen.queryByRole("button", { name: "会话操作" })).toBeNull();
  const toolbar = document.querySelector<HTMLElement>(".board-toolbar")!;
  fireEvent.click(await within(toolbar).findByRole("button", { name: "阅读会话库" }));
  await screen.findByText("Current conversation text");
  expect((await screen.findByRole("button", { name: "one.md" })).getAttribute("aria-current")).toBe("true");
  expect(screen.getByRole("button", { name: "mobile" })).toBeTruthy();
  expect(api.callsOf("libraryFolders")).toContainEqual([null]);
});

it("keeps the saved path inert and exposes only the folder icon as an OS open action", async () => {
  const api = createFakeApi(testData, { markdownLibrary: async () => "/library" });
  renderApp(testData, "zh", api);
  openLibrarySettings();
  const folder = await screen.findByRole("button", { name: "在 Finder 中打开会话库" });
  expect(folder.textContent).toBe("");
  expect(screen.getByText("/library").tagName).toBe("SPAN");
  fireEvent.click(screen.getByText("/library"));
  expect(api.callsOf("openMarkdown")).toEqual([]);
  fireEvent.click(folder);
  await waitFor(() => expect(api.callsOf("openMarkdown")).toEqual([[null, null, null]]));
});
