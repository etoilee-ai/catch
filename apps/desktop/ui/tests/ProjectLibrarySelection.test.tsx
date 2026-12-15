import { libraryListing } from "./support/library";
import { afterEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import type { Api } from "../src/api/api";
import { testData } from "./fixture";
import { openProject, renderApp } from "./renderApp";
import { createFakeApi } from "./support/fakeApi";
import { expectTechnicalDetails } from "./support/technicalDetails";

afterEach(cleanup);
const project = "/Users/dev/work/storefront";
const first = testData.sessions[0]!;

async function browseProject() {
  fireEvent.click(await projectHeader().findByRole("button", { name: "阅读会话库" }));
}

function projectHeader() {
  return within(document.querySelector<HTMLElement>(".project-band")!);
}

function libraryApi(locate: Api["libraryConversation"]) {
  return createFakeApi(testData, {
    markdownLibrary: async () => "/library",
    libraryConversation: locate,
    libraryFolders: async () => libraryListing(["storefront"], "storefront"),
    libraryDocuments: async () => ["one.md", "two.md"],
    libraryBody: async (path) => path + " text",
  });
}

async function rememberOtherFile() {
  await browseProject();
  fireEvent.click(await screen.findByRole("button", { name: "two.md" }));
  await screen.findByText("storefront/two.md text");
  fireEvent.click(screen.getByRole("button", { name: "← 返回 storefront" }));
  await waitFor(() =>
    expect(document.activeElement).toBe(projectHeader().getByRole("button", { name: "阅读会话库" })),
  );
}

it("selects the viewed conversation from the project reader entry ahead of its reading history", async () => {
  const locate = vi.fn<Api["libraryConversation"]>().mockResolvedValue([project, "storefront/one.md"]);
  const api = libraryApi(locate);
  renderApp(testData, "zh", api);
  await openProject("storefront");
  await rememberOtherFile();
  fireEvent.click(await screen.findByRole("button", { name: /^登录页在 Safari/ }));
  await screen.findByRole("region", { name: "对话" });
  await browseProject();
  expect(await screen.findByText("storefront/one.md text")).toBeTruthy();
  expect(locate).toHaveBeenCalledWith(first.agent, first.session_id);
  expect(screen.getByRole("button", { name: "one.md" }).getAttribute("aria-current")).toBe("true");
  expect(screen.getByRole("button", { name: /storefront/, expanded: true })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "← 返回 storefront" }));
  await waitFor(() =>
    expect(document.activeElement).toBe(projectHeader().getByRole("button", { name: "阅读会话库" })),
  );
  expect(screen.getByRole("region", { name: "对话" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "关闭，回到时间轴" }));
  await browseProject();
  expect(await screen.findByText("storefront/one.md text")).toBeTruthy();
  expect(locate).toHaveBeenCalledTimes(1);
});

it.each(["missing", "regrouped"])(
  "keeps the project files available when the current Markdown is %s",
  async (reason) => {
    const api = libraryApi(async () => {
      if (reason === "regrouped") return ["/another-project", "other/current.md"];
      throw { kind: "failed", message: "conversation file missing", retryable: false };
    });
    renderApp(testData, "zh", api);
    await openProject("storefront");
    await rememberOtherFile();
    fireEvent.click(await screen.findByRole("button", { name: /^登录页在 Safari/ }));
    await screen.findByRole("region", { name: "对话" });
    await browseProject();
    await screen.findByText(/没能读取当前会话的 Markdown 文件/);
    if (reason === "missing") expectTechnicalDetails("conversation file missing");
    expect(screen.queryByText("storefront/two.md text")).toBeNull();
    expect(document.querySelector(".library-leaf[aria-current]")).toBeNull();
    fireEvent.click(await screen.findByRole("button", { name: "two.md" }));
    expect(await screen.findByText("storefront/two.md text")).toBeTruthy();
  },
);

it("shows the file list without choosing a different conversation when no conversation is open", async () => {
  const locate = vi.fn<Api["libraryConversation"]>();
  const api = libraryApi(locate);
  api.libraryDocuments = async () => ["only.md"];
  renderApp(testData, "zh", api);
  await openProject("storefront");
  await browseProject();
  await screen.findByRole("button", { name: "only.md" });
  expect(screen.getByText("选择文件开始阅读")).toBeTruthy();
  expect(locate).not.toHaveBeenCalled();
  expect(api.callsOf("libraryBody")).toEqual([]);
});

it.each(["resolve", "reject"])(
  "ignores a late project lookup %s after switching conversations",
  async (result) => {
    let resolve!: (location: [string, string]) => void;
    let reject!: (error: unknown) => void;
    const lookup = new Promise<[string, string]>((done, fail) => {
      resolve = done;
      reject = fail;
    });
    const api = libraryApi(() => lookup);
    renderApp(testData, "zh", api);
    await openProject("storefront");
    fireEvent.click(await screen.findByRole("button", { name: /^登录页在 Safari/ }));
    await screen.findByRole("region", { name: "对话" });
    await browseProject();
    await waitFor(() => expect(api.callsOf("libraryConversation")).toHaveLength(1));
    expect(projectHeader().getByRole("button", { name: "阅读会话库" }).getAttribute("aria-busy")).toBe(
      "true",
    );
    fireEvent.click(projectHeader().getByRole("button", { name: "阅读会话库" }));
    expect(api.callsOf("libraryConversation")).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: /^给购物车加上数量上限/ }));
    await waitFor(() => expect(api.callsOf("chatHistory")).toContainEqual(["codex", "s2"]));
    await act(async () => {
      if (result === "resolve") resolve([project, "storefront/one.md"]);
      else reject({ kind: "failed", message: "stale lookup failure", retryable: false });
      await lookup.catch(() => {});
    });
    expect(screen.getByRole("region", { name: "对话" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "← 返回 storefront" })).toBeNull();
  },
);
