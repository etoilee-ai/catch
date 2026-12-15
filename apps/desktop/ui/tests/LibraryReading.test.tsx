import { libraryListing } from "./support/library";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { testData } from "./fixture";
import { openLibrarySettings, renderApp } from "./renderApp";
import { createFakeApi } from "./support/fakeApi";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 11, 11, 12));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it("reads conversation dates in local time and keeps authored headings and code intact", async () => {
  const at = new Date(2026, 11, 9, 4, 18, 21).toISOString();
  const turn = (role: string, stamp: string, text: string) =>
    `<!-- catch:message ${role.toLowerCase()} ${stamp || "-"} ${text.length} -->\n\n## ${role} ${stamp}\n\n${text}\n\n`;
  const body =
    "<!-- catch:conversation:2 -->\n\n# Reading notes\n\nproject · test-agent\n\n## Review notes\n\nMy notes.\n\n## References\n\nRecorded links.\n\n" +
    turn("User", at, "Keep the detail.") +
    turn(
      "Assistant",
      "",
      "### Evidence\n\nRecorded result.\n\n```md\n## User 2020-01-01T00:00:00Z\n```\n\n### Next steps\n\nRead the recorded evidence.",
    );
  const api = createFakeApi(testData, {
    markdownLibrary: async () => "/notes",
    libraryFolders: async () => libraryListing(["project"], null),
    libraryDocuments: async () => ["2026-12-09 Reading notes - abcdef123456.md"],
    libraryBody: async () => body,
  });
  renderApp(testData, "zh", api);
  openLibrarySettings();
  fireEvent.click(await screen.findByRole("button", { name: "阅读会话库" }));
  fireEvent.click(await screen.findByRole("button", { name: "project" }));
  fireEvent.click(await screen.findByRole("button", { name: /Reading notes/ }));
  expect(await screen.findByText("04:18")).toBeTruthy();
  expect(screen.getByText("Agent", { selector: ".library-author span" })).toBeTruthy();
  expect(screen.getByText("时间未知", { selector: ".library-author span" })).toBeTruthy();
  expect(screen.getByRole("heading", { name: "Evidence" })).toBeTruthy();
  expect(screen.getByText("## User 2020-01-01T00:00:00Z")).toBeTruthy();
  const outline = screen.getByRole("navigation", { name: "本页目录" });
  expect(
    within(outline)
      .getAllByRole("button")
      .map((button) => button.textContent),
  ).toEqual(["Review notes", "References", "Evidence", "Next steps"]);
  act(() => screen.getByText("04:18").focus());
  expect(screen.getByRole("tooltip").textContent).toContain("04:18:21 UTC");
  fireEvent.keyDown(screen.getByText("04:18"), { key: "Escape" });
  expect(screen.queryByRole("tooltip")).toBeNull();
});

it("keeps metadata-only conversations free of tabs and a redundant outline", async () => {
  const text = "Recorded reply.";
  const body = `<!-- catch:conversation:2 -->

# Reading notes

project · ${testData.agents[0]!.id}

<!-- catch:message assistant - ${text.length} -->

## Assistant

${text}

`;
  const api = createFakeApi(testData, {
    markdownLibrary: async () => "/notes",
    libraryFolders: async () => libraryListing(["project"], null),
    libraryDocuments: async () => ["notes.md"],
    libraryBody: async () => body,
  });
  renderApp(testData, "zh", api);
  openLibrarySettings();
  fireEvent.click(await screen.findByRole("button", { name: "阅读会话库" }));
  fireEvent.click(await screen.findByRole("button", { name: "project" }));
  fireEvent.click(await screen.findByRole("button", { name: "notes.md" }));
  expect(await screen.findByText(text)).toBeTruthy();
  const back = screen.getByRole("button", { name: "← 返回设置" });
  expect(back.textContent).toBe("");
  expect(back.querySelector("svg")).toBeTruthy();
  expect(
    await screen.findByText(testData.agents[0]!.name, { selector: ".library-author span" }),
  ).toBeTruthy();
  expect(screen.queryByRole("navigation", { name: "本页目录" })).toBeNull();
  expect(screen.queryByRole("button", { name: "对话" })).toBeNull();
  expect(screen.queryByRole("button", { name: "执行记录" })).toBeNull();
  expect(screen.queryByRole("button", { name: "刷新" })).toBeNull();
  for (const name of ["切换文件列表"]) {
    const button = screen.getByRole("button", { name });
    expect(button.textContent).toBe("");
    expect(button.getAttribute("data-variant")).toBe("ghost");
  }
});

it("updates disk reads while the library is open and stops after leaving", async () => {
  vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
  let text = "# Notes\n\nOriginal words.";
  const names = ["notes.md"];
  const readBody = vi.fn<() => Promise<string>>(async () => text);
  const api = createFakeApi(testData, {
    markdownLibrary: async () => "/notes",
    libraryFolders: async () => libraryListing(["project"], null),
    libraryDocuments: async () => [...names],
    libraryBody: readBody,
  });
  renderApp(testData, "zh", api);
  openLibrarySettings();
  fireEvent.click(await screen.findByRole("button", { name: "阅读会话库" }));
  fireEvent.click(await screen.findByRole("button", { name: "project" }));
  fireEvent.click(await screen.findByRole("button", { name: "notes.md" }));
  expect(await screen.findByText("Original words.")).toBeTruthy();
  text = "# Notes\n\nExternally edited words.";
  names.push("new.md");
  await act(() => vi.advanceTimersByTimeAsync(2000));
  expect(await screen.findByText("Externally edited words.")).toBeTruthy();
  expect(await screen.findByRole("button", { name: "new.md" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "刷新" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "← 返回设置" }));
  const reads = readBody.mock.calls.length;
  await act(() => vi.advanceTimersByTimeAsync(6000));
  expect(readBody).toHaveBeenCalledTimes(reads);
});
