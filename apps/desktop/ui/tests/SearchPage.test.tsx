import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Api, Artifact, ArtifactHit, SearchResults } from "../src/api";
import { failedSync, highlights, searchResults, testData } from "./fixture";
import { renderApp } from "./renderApp";
import { createFakeApi, type FakeData } from "./support/fakeApi";
import { expectTechnicalDetails } from "./support/technicalDetails";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

/** An artifact as a search finds it by `name`, its file name or title. */
function artifactHit(artifact: Artifact, name: string, term: string): ArtifactHit {
  const {
    title: _title,
    created: _created,
    prompt: _prompt,
    references: _r,
    references_cut: _cut,
    ...fields
  } = artifact;
  return { ...fields, name, highlights: highlights(name, term), body: null };
}

const [login] = testData.sessions;
const [notes] = testData.artifacts!;
const billing = testData.projects[1]!;

/**
 * What the engine finds in `testData` for each query the tests type: the user's words and the
 * troubleshooting notes for "safari", the billing project for its name; nothing for any other.
 */
function found(query: string): SearchResults {
  if (query === "safari")
    return searchResults({
      prompts: [
        {
          session: login!,
          snippet: login!.first_prompt!,
          highlights: highlights(login!.first_prompt!, query),
          at: login!.started_at,
        },
      ],
      artifacts: [artifactHit(notes!, "Safari 白屏排查.md", query)],
    });
  if (query === "bill" || query === "billing")
    return searchResults({ projects: [{ project: billing, highlights: highlights(billing.name, query) }] });
  return searchResults({});
}

const readable: FakeData = {
  ...testData,
  search: found,
  sources: testData.sources.map((source) => ({ ...source, unreadable: [] })),
};

function openSearch(data: FakeData = { ...testData, search: found }, api: Api = createFakeApi(data)) {
  renderApp(data, "zh", api);
  fireEvent.click(screen.getByRole("button", { name: "搜索" }));
  return screen.getByRole("searchbox", { name: "搜索内容" });
}

describe("search page", () => {
  it("keeps title activity dates distinct from matched-message dates", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 11, 9, 12));
    const hit = {
      session: login!,
      snippet: "safari",
      highlights: [],
      at: new Date(2026, 11, 8, 9, 40).getTime(),
    };
    const data = { ...readable, search: () => searchResults({ conversations: [hit], prompts: [hit] }) };
    fireEvent.change(openSearch(data), { target: { value: "safari" } });
    const titles = await screen.findByRole("list", { name: "对话" });
    const prompts = screen.getByRole("list", { name: "你说过的话" });
    expect(titles.textContent).toContain("12/8 09:40");
    expect(prompts.textContent).toContain("12 月 8 日 09:40");
  });

  it("finds the user's words, artifacts and projects, with the matches marked", async () => {
    fireEvent.change(openSearch(), { target: { value: "safari" } });
    const said = await screen.findByRole("list", { name: "你说过的话" });
    expect(within(said).getByText("Safari").tagName).toBe("MARK");
    const artifacts = screen.getByRole("list", { name: "资料" });
    expect(within(artifacts).getByText(/白屏排查\.md/)).toBeTruthy();
    expect(within(artifacts).getByText(/^文档 · storefront · /)).toBeTruthy();

    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "bill" } });
    const projects = await screen.findByRole("list", { name: "项目" });
    fireEvent.click(within(projects).getByRole("button", { name: /billing/ }));
    expect(await screen.findByRole("heading", { name: "billing" })).toBeTruthy();
  });

  it("previews each kind before the long list of prompts and shows more results with the same query", async () => {
    const matches = found("safari");
    const prompt = matches.prompts[0]!;
    const { projects } = found("bill");
    const limitNote = "仅显示最近 50 条。可用更具体的关键词缩小范围。";
    const searches = vi.fn<Api["search"]>(async () => ({
      ...matches,
      projects,
      truncated: { conversations: false, prompts: true, artifacts: false },
      prompts: Array.from({ length: 50 }, (_, index) => ({
        ...prompt,
        at: (prompt.at ?? 0) - index,
      })),
    }));
    const input = openSearch(readable, createFakeApi(readable, { search: searches }));
    fireEvent.change(input, { target: { value: "safari" } });

    const main = within(screen.getByRole("main"));
    const prompts = await main.findByRole("list", { name: "你说过的话" });
    expect(main.getAllByRole("list")).toEqual([
      main.getByRole("list", { name: "项目" }),
      main.getByRole("list", { name: "资料" }),
      prompts,
    ]);
    expect(within(prompts).getAllByRole("listitem")).toHaveLength(3);
    expect(main.queryByText(limitNote)).toBeNull();
    const categories = screen.getByRole("group", { name: "搜索分类" });
    const more = screen.getByRole("button", { name: "查看更多「你说过的话」结果" });
    expect(more.textContent).toBe("查看更多");
    fireEvent.click(more);
    const promptCategory = within(categories).getByRole("button", { name: "你说过的话", pressed: true });
    expect(document.activeElement).toBe(promptCategory);
    expect(within(screen.getByRole("list", { name: "你说过的话" })).getAllByRole("listitem")).toHaveLength(
      50,
    );
    expect(main.getByText(limitNote)).toBeTruthy();
    expect(screen.queryByRole("list", { name: "资料" })).toBeNull();
    expect((input as HTMLInputElement).value).toBe("safari");
    expect(searches).toHaveBeenCalledExactlyOnceWith("safari", true);

    fireEvent.click(within(categories).getByRole("button", { name: "资料" }));
    await main.findByRole("list", { name: "资料" });
    expect(searches).toHaveBeenLastCalledWith("safari", true);
    expect(main.queryByText(limitNote)).toBeNull();
    fireEvent.click(within(categories).getByRole("button", { name: "全部" }));
    expect(within(screen.getByRole("list", { name: "你说过的话" })).getAllByRole("listitem")).toHaveLength(3);
  });

  it("shows an empty state for the selected category when other categories have matches", async () => {
    fireEvent.change(openSearch(readable), { target: { value: "billing" } });
    const main = within(screen.getByRole("main"));
    expect(await main.findByRole("list", { name: "项目" })).toBeTruthy();

    const categories = main.getByRole("group", { name: "搜索分类" });
    fireEvent.click(within(categories).getByRole("button", { name: "资料" }));
    expect(await main.findByRole("heading", { name: "没有找到“billing”" })).toBeTruthy();
    expect(main.getByText("搜索范围 · 资料")).toBeTruthy();
  });

  // What a search leaves out and counts is the engine's rule (catch_engine::search); the page says
  // how much was left out and what that means.
  it("says how many matches were left out, and that the user said them only when words were", async () => {
    const note = "有 1 处在已归档的对话或已隐藏的项目里，没有列出。";
    const leftOut = (query: string): SearchResults =>
      searchResults({
        // The user's words were left out for one query; for the other only a hidden project's name.
        left_out:
          query === "发票"
            ? { conversations: 0, prompts: 1, artifacts: 0, projects: 0 }
            : { conversations: 0, prompts: 0, artifacts: 0, projects: 1 },
      });
    fireEvent.change(openSearch({ ...readable, search: leftOut }), {
      target: { value: "发票" },
    });
    expect(await screen.findByText(note)).toBeTruthy();
    expect(screen.getByRole("heading", { name: "没有找到“发票”" })).toBeTruthy();

    // A hidden project's name is pointed out too, though it is not something the user said.
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "billing" } });
    expect(await screen.findByRole("heading", { name: "没有说过“billing”" })).toBeTruthy();
    expect(screen.getByText(note)).toBeTruthy();
  });

  it("claims nothing about a new word until it was searched, and spins in the box meanwhile", async () => {
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    const input = openSearch({
      ...readable,
      search: async (word) => {
        if (word === "safari") await held;
        return found(word);
      },
    });
    fireEvent.change(input, { target: { value: "没有这个词" } });
    expect(await screen.findByRole("heading", { name: "没有说过“没有这个词”" })).toBeTruthy();
    fireEvent.change(input, { target: { value: "safari" } });
    expect(await screen.findByRole("status", { name: "正在搜索“safari”" })).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole("heading", { name: /没有说过/ })).toBeNull());
    expect(screen.queryByRole("heading", { name: "没有说过“safari”" })).toBeNull();
    release();
    expect(await screen.findByRole("list", { name: "你说过的话" })).toBeTruthy();
    expect(screen.queryByRole("status", { name: "正在搜索“safari”" })).toBeNull();
  });

  it("says the user never said it only when every source was read and none is left out", async () => {
    fireEvent.change(openSearch(readable), { target: { value: "没有这个词" } });
    expect(await screen.findByRole("heading", { name: "没有说过“没有这个词”" })).toBeTruthy();
    cleanup();

    for (const [data, heading] of [
      [readable, "You never said “nothing”"],
      // The development data has a Codex directory Catch could not read.
      [testData, "Nothing found for “nothing”"],
    ] as const) {
      renderApp(data, "en", createFakeApi(data));
      fireEvent.click(screen.getByRole("button", { name: "Search" }));
      fireEvent.change(screen.getByRole("searchbox"), { target: { value: "nothing" } });
      expect(await screen.findByRole("heading", { name: heading })).toBeTruthy();
      cleanup();
    }
  });

  it("says what it searched when nothing matches, and that unread sources may hold more", async () => {
    const search = openSearch({
      ...testData,
      sync: {
        state: "synced_with_errors",
        at: null,
        unread: {
          path: "/Users/dev/.codex/sessions/2026/11",
          agent: "codex",
          agents: ["codex"],
          problem: { code: "system" as const, detail: "Permission denied (os error 13)" },
          count: 1,
          quarantined: false,
          retried: true,
        },
      },
    });
    fireEvent.change(search, { target: { value: "没有这个词" } });
    expect(await screen.findByRole("heading", { name: "没有找到“没有这个词”" })).toBeTruthy();
    expect(screen.getByText("搜过对话标题、你说的话、资料标题、文件名和正文、项目名")).toBeTruthy();
    // The count comes from the sources' health, not from the banner's text.
    expect(await screen.findByText("有 1 处来源没读到，可能还有更多结果。")).toBeTruthy();
  });

  it("says the results may be incomplete when nothing is found after a sync that did not finish", async () => {
    const sync = failedSync("No space left on device (os error 28)");
    fireEvent.change(openSearch({ ...testData, sync }), { target: { value: "没有这个词" } });
    expect(await screen.findByRole("heading", { name: "没有找到“没有这个词”" })).toBeTruthy();
    expect(screen.getByText("搜过对话标题、你说的话、资料标题、文件名和正文、项目名")).toBeTruthy();
    expect(await screen.findByText("上次同步没有完成，结果可能不全。")).toBeTruthy();
    expect(screen.getByText("同步未完成")).toBeTruthy();
  });

  it("shows why a search failed, with a retry", async () => {
    fireEvent.change(
      openSearch({ ...testData, failure: { kind: "failed", message: "index.db is locked" } }),
      {
        target: { value: "safari" },
      },
    );
    expect(await screen.findByText("搜索没有完成")).toBeTruthy();
    expect(screen.getByText("这次操作未能完成。请重试。")).toBeTruthy();
    // SQLite's own words stay behind 「详情」, closed.
    expectTechnicalDetails("index.db is locked");
    expect(screen.getByRole("button", { name: "重试" })).toBeTruthy();
  });

  it("offers sync recovery in place of results when the search is blocked by sync", async () => {
    const reason = "no such table: idx.prompt_choice_alias";
    const data: FakeData = {
      ...testData,
      sync: failedSync(reason),
      failure: { kind: "store", reason: { code: "system", detail: reason }, retryable: true },
    };
    const api = createFakeApi(data);
    const search = vi.spyOn(api, "search");
    fireEvent.change(openSearch(data, api), { target: { value: "safari" } });
    await waitFor(() => expect(search.mock.calls.at(-1)?.[0]).toBe("safari"));
    await act(() => search.mock.results.at(-1)?.value.catch(() => undefined));

    expect(await screen.findByText("暂时无法同步会话")).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toContain("新内容可能暂未显示。");
    expectTechnicalDetails(reason);
    expect(screen.queryByText("搜索没有完成")).toBeNull();
    expect(screen.queryByLabelText("正在搜索")).toBeNull();
    expect(screen.getAllByRole("button", { name: "重试" })).toHaveLength(1);
  });
});

it("previews a matching file in search and restores the result after visiting the source", async () => {
  const input = openSearch();
  fireEvent.change(input, { target: { value: "safari" } });
  const file = within(await screen.findByRole("list", { name: "资料" })).getByRole("button");
  fireEvent.click(file);
  const preview = within(await screen.findByRole("region", { name: "资料预览" }));
  expect(input).toHaveProperty("value", "safari");
  fireEvent.click(preview.getByRole("button", { name: "打开关联会话" }));
  fireEvent.click(await screen.findByRole("button", { name: "返回搜索结果" }));
  expect(screen.getByRole("searchbox")).toHaveProperty("value", "safari");
  fireEvent.click(screen.getByRole("button", { name: "关闭预览" }));
  expect(document.activeElement).toBe(file);
});

it("disables stale file previews until the replacement results arrive", async () => {
  const input = openSearch();
  fireEvent.change(input, { target: { value: "safari" } });
  const file = within(await screen.findByRole("list", { name: "资料" })).getByRole("button");
  fireEvent.change(input, { target: { value: "safari 2" } });
  expect(file).toHaveProperty("disabled", true);
  fireEvent.click(file);
  expect(screen.queryByRole("region", { name: "资料预览" })).toBeNull();
  fireEvent.change(input, { target: { value: "safari" } });
  expect(file).toHaveProperty("disabled", false);
});
