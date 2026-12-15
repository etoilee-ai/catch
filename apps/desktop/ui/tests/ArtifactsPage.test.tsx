import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Api } from "../src/api";
import { failedSync, syncWrote, testData } from "./fixture";
import { dayOf, directory, extension } from "../src/shared/files";
import { renderApp } from "./renderApp";
import { createFakeApi, type FakeData } from "./support/fakeApi";
import { expectTechnicalDetails } from "./support/technicalDetails";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

/** Shows the artifacts page from the rail. */
function showArtifacts() {
  const rail = screen.getByRole("navigation", { name: "页面" });
  fireEvent.click(within(rail).getByRole("button", { name: "资料" }));
}

/**
 * Renders the app on the artifacts page; `calls()` says which files the user asked to open or
 * show, in order.
 */
async function openArtifactsPage(data: FakeData = testData, overrides: Partial<Api> = {}) {
  const api = createFakeApi(data, overrides);
  renderApp(data, "zh", api);
  showArtifacts();
  await screen.findByRole("heading", { name: "资料" });
  return () =>
    api.calls.flatMap(({ method, args }) =>
      method === "openArtifact"
        ? [`open ${args[0]}`]
        : method === "revealArtifact"
          ? [`reveal ${args[0]}`]
          : [],
    );
}

function showMissingRecords() {
  fireEvent.click(screen.getByRole("button", { name: "更多选项" }));
  fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "显示找不到文件的资料" }));
  fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
}

describe("artifacts page", () => {
  it("lists artifacts by day with their title, path, project and agent", async () => {
    // Groups follow the local calendar day, so the clock stands at noon and the development data,
    // written relative to the moment it loaded, moves with it: just after midnight a file written
    // six minutes earlier belongs to yesterday.
    const noon = new Date(2026, 10, 20, 12, 0).getTime();
    const shift = noon - Date.now();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(noon);
    await openArtifactsPage({
      ...testData,
      artifacts: testData.artifacts?.map((artifact) => ({
        ...artifact,
        written_at: artifact.written_at === null ? null : artifact.written_at + shift,
      })),
    });
    const today = await screen.findByRole("region", { name: "今天" });
    // A document's own title, else its file name; the directory is shown inside the project.
    expect(within(today).getByRole("button", { name: "Safari 白屏排查记录" })).toBeTruthy();
    const path = within(today).getByTitle(/\/docs\/Safari 白屏排查\.md$/);
    expect(path.textContent).toBe("docs/Safari 白屏排查.md");
    expect(within(today).getByRole("button", { name: "index.html" })).toBeTruthy();
    expect(within(today).getAllByText("storefront", { selector: ".artifact-project-name" })).toHaveLength(2);
    expect(within(today).getByText("Codex")).toBeTruthy();
    // What the user said when the file last changed goes with its title.
    const title = within(today).getByRole("button", { name: "Safari 白屏排查记录" });
    act(() => title.focus());
    const [pathId, promptId] = (title.getAttribute("aria-describedby") ?? "").split(/\s+/);
    expect(pathId).toBe(path.id);
    const said = document.getElementById(promptId ?? "");
    expect(said?.textContent).toBe(
      "最后一次改它时，你说的登录页在 Safari 上白屏，帮我查一下原因。再记录排查过程。",
    );

    showMissingRecords();
    const earlier = screen.getByRole("region", { name: "更早" });
    // A missing file keeps its preview and source, with filesystem actions disabled.
    expect(within(earlier).getByText("已移动或删除")).toBeTruthy();
    expect(
      (within(earlier).getByRole("button", { name: "在 Finder 中显示" }) as HTMLButtonElement).disabled,
    ).toBe(true);
    fireEvent.click(within(earlier).getByRole("button", { name: "invoices-by-month.csv" }));
    const preview = within(screen.getByRole("region", { name: "资料预览" }));
    expect(preview.getByRole("status").textContent).toMatch(/移动或删除/);
    expect(preview.getByRole<HTMLButtonElement>("button", { name: "用默认应用打开" }).disabled).toBe(true);
    expect(preview.getByRole("button", { name: "打开关联会话" })).toBeTruthy();
  });

  it("ties what was said to a title whose path has spaces", async () => {
    await openArtifactsPage({
      ...testData,
      artifacts: testData.artifacts?.map((artifact, at) =>
        at === 0 ? { ...artifact, path: "/Users/dev/work/storefront/My Docs/notes.md" } : artifact,
      ),
    });
    const title = await screen.findByRole("button", { name: "Safari 白屏排查记录" });
    // Whitespace separates the ids `aria-describedby` names.
    const ids = (title.getAttribute("aria-describedby") ?? "").split(/\s+/);
    expect(ids.map((id) => document.getElementById(id)?.textContent)).toEqual([
      "My Docs/notes.md",
      "最后一次改它时，你说的登录页在 Safari 上白屏，帮我查一下原因。再记录排查过程。",
    ]);
  });

  it("renders the artifact's source prompt as read-only Markdown on focus", async () => {
    const prompt =
      "**先复测** [排查记录](https://example.com/checks) 和 `Safari` &amp; 本机 <!-- 用户原话 -->\n\n~~~\ntest\n~~~";
    await openArtifactsPage({
      ...testData,
      artifacts: testData.artifacts?.map((artifact, index) =>
        index === 0 ? { ...artifact, prompt } : artifact,
      ),
    });
    const title = await screen.findByRole("button", { name: "Safari 白屏排查记录" });
    const promptId = title.getAttribute("aria-describedby")!.split(/\s+/).at(-1)!;
    const description = document.getElementById(promptId)!;
    const preview = "最后一次改它时，你说的先复测 排查记录 和 Safari & 本机 <!-- 用户原话 --> ‹代码 1 行›";
    expect(description.textContent).toBe(preview);
    expect(description.querySelector(".markdown-content")).toBeNull();
    act(() => title.focus());
    const tooltip = within(screen.getByRole("tooltip"));
    expect(tooltip.getByText(/<!-- 用户原话 -->/u)).toBeTruthy();
    expect(tooltip.getByText("先复测").tagName).toBe("STRONG");
    expect(tooltip.getByText("Safari").tagName).toBe("CODE");
    expect(tooltip.getByText("‹代码 1 行›")).toBeTruthy();
    expect(tooltip.getByText("排查记录").tagName).toBe("SPAN");
    expect(tooltip.queryByRole("link")).toBeNull();
    expect(
      screen.getByRole("button", {
        name: "Safari 白屏排查记录",
        description: /先复测.*排查记录.*Safari.*‹代码 1 行›/u,
      }),
    ).toBe(title);
    act(() => title.blur());
    expect(description.querySelector(".markdown-content")).toBeNull();
    expect(description.textContent).toBe(preview);
  });

  it("opens and shows files, and lists what a page uses under it", async () => {
    // A script may run in its default app, and the shell will not open it there.
    const script = "/Users/dev/work/storefront/design/cart/cart.js";
    const calls = await openArtifactsPage(testData, {
      openArtifact: async (path) => {
        if (path === script) throw { kind: "not_openable", path };
      },
    });
    fireEvent.click(await screen.findByRole("button", { name: "Safari 白屏排查记录" }));
    const preview = within(screen.getByRole("region", { name: "资料预览" }));
    expect(calls()).toEqual([]);
    expect(await preview.findByText("这份文件无法在这里预览。", { exact: false })).toBeTruthy();
    const [, openFromNote] = preview.getAllByRole("button", { name: "用默认应用打开" });
    fireEvent.click(openFromNote!);
    await waitFor(() => expect(calls()).toEqual(["open /Users/dev/work/storefront/docs/Safari 白屏排查.md"]));
    fireEvent.click(preview.getByRole("button", { name: "关闭预览" }));
    const page = screen.getByRole("button", { name: "index.html" }).closest("li") as HTMLElement;
    fireEvent.click(within(page).getAllByRole("button", { name: "在 Finder 中显示" })[0] as HTMLElement);

    fireEvent.click(within(page).getByRole("button", { name: "引用了 4 个文件" }));
    const checkout = "/Users/dev/work/storefront/design/cart/checkout.html";
    fireEvent.click(within(page).getByRole("button", { name: checkout }));
    // Catch says so and points to showing it instead.
    fireEvent.click(within(page).getByRole("button", { name: script }));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "cart.js 可能是一个程序，Catch 不会运行它。可以在 Finder 中显示。",
    );
    const scriptRow = within(page).getByRole("button", { name: script }).closest("li") as HTMLElement;
    fireEvent.click(within(scriptRow).getByRole("button", { name: "在 Finder 中显示" }));
    expect(within(page).getByText("已移动或删除")).toBeTruthy();
    // Each button starts its action within the click; the page reports the result afterwards.
    await waitFor(() =>
      expect(calls()).toEqual([
        "open /Users/dev/work/storefront/docs/Safari 白屏排查.md",
        "reveal /Users/dev/work/storefront/design/cart/index.html",
        `open ${checkout}`,
        `open ${script}`,
        `reveal ${script}`,
      ]),
    );
    fireEvent.click(within(page).getByRole("button", { name: "收起" }));
    expect(within(page).queryByRole("button", { name: checkout })).toBeNull();
  });

  it("filters by kind, project and name, and says how many are left", async () => {
    await openArtifactsPage();
    showMissingRecords();
    fireEvent.click(await screen.findByRole("button", { name: "所有类型" }));
    fireEvent.click(screen.getByRole("menuitemradio", { name: /^表格/ }));
    expect(screen.getByText("1 份资料")).toBeTruthy();
    expect(screen.queryByRole("region", { name: "今天" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "清除筛选" }));
    fireEvent.click(screen.getByRole("button", { name: "所有项目" }));
    fireEvent.change(screen.getByRole("searchbox", { name: "找项目" }), { target: { value: "bill" } });
    expect(screen.queryByRole("menuitemradio", { name: /storefront/ })).toBeNull();
    fireEvent.click(screen.getByRole("menuitemradio", { name: /^billing/ }));
    expect(screen.getByText("1 份资料")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "清除筛选" }));
    fireEvent.change(screen.getByRole("searchbox", { name: "搜索资料" }), {
      target: { value: "没有这个" },
    });
    expect(await screen.findByText("没有符合条件的资料")).toBeTruthy();
  });

  it("leaves out a hidden project's artifacts, and the project from the filter", async () => {
    // As the engine lists them with storefront hidden: neither the project nor its artifacts.
    const storefront = "/Users/dev/work/storefront";
    await openArtifactsPage({
      ...testData,
      projects: testData.projects.filter((project) => project.id !== storefront),
      hiddenProjects: testData.projects.filter((project) => project.id === storefront),
      artifacts: testData.artifacts?.filter((artifact) => artifact.project_id !== storefront),
    });
    showMissingRecords();
    const earlier = await screen.findByRole("region", { name: "更早" });
    expect(within(earlier).getByText("billing", { selector: ".artifact-project-name" })).toBeTruthy();
    expect(screen.queryByRole("region", { name: "今天" })).toBeNull();
    expect(screen.queryByText("Safari 白屏排查记录")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "所有项目" }));
    expect(screen.getByRole("menuitemradio", { name: /^billing/ })).toBeTruthy();
    expect(screen.queryByRole("menuitemradio", { name: /storefront/ })).toBeNull();
  });

  it("says when a file was moved or deleted after the list was read", async () => {
    const data: FakeData = { ...testData };
    await openArtifactsPage(data, {
      // The file is gone when the preview reads it; the engine then lists it as missing.
      previewArtifact: (path) => {
        data.artifacts = data.artifacts?.map((artifact) =>
          artifact.path === path ? { ...artifact, missing: true } : artifact,
        );
        return Promise.reject({ kind: "file_missing", path });
      },
    });
    const title = await screen.findByRole("button", { name: "Safari 白屏排查记录" });
    fireEvent.click(title);
    const preview = within(screen.getByRole("region", { name: "资料预览" }));
    expect((await preview.findByRole("status")).textContent).toMatch(/移动或删除/);
    expect(preview.getByTitle("/Users/dev/work/storefront/docs/Safari 白屏排查.md")).toBeTruthy();
    expect(preview.getByRole<HTMLButtonElement>("button", { name: "用默认应用打开" }).disabled).toBe(true);
    await waitFor(() => expect(screen.queryByRole("button", { name: "Safari 白屏排查记录" })).toBeNull());
    expect(screen.getByRole("region", { name: "资料预览" })).toBeTruthy();
  });

  it("explains when the default app cannot safely open a file", async () => {
    const path = "/Users/dev/work/storefront/docs/Safari 白屏排查.md";
    await openArtifactsPage(
      { ...testData, previews: { [path]: { kind: "text", text: "# 排查过程", truncated: false } } },
      { openArtifact: (asked) => Promise.reject({ kind: "not_openable", path: asked }) },
    );
    fireEvent.click(await screen.findByRole("button", { name: "Safari 白屏排查记录" }));
    const preview = within(screen.getByRole("region", { name: "资料预览" }));
    await preview.findByRole("heading", { name: "排查过程" });
    fireEvent.click(preview.getByRole("button", { name: "用默认应用打开" }));
    expect((await preview.findByRole("alert")).textContent).toContain("可以在 Finder 中显示");
    expect(preview.getByRole<HTMLButtonElement>("button", { name: "在 Finder 中显示" }).disabled).toBe(false);
  });

  it("goes back to the conversation that wrote a file", async () => {
    await openArtifactsPage();
    showMissingRecords();
    const earlier = await screen.findByRole("region", { name: "更早" });
    fireEvent.click(within(earlier).getByRole("button", { name: "invoices-by-month.csv" }));
    const preview = within(screen.getByRole("region", { name: "资料预览" }));
    fireEvent.click(preview.getByRole("button", { name: "打开关联会话" }));
    // The conversation that wrote it opens beside the list of its project, billing.
    expect(await screen.findByRole("heading", { name: "billing" })).toBeTruthy();
    expect(await screen.findByRole("region", { name: "对话" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "接着做" })).toBeTruthy();
  });

  it("offers sync recovery inside unavailable content and keeps a distinct read error", async () => {
    const sync = failedSync("File exists (os error 17)");
    const failure = { kind: "store", reason: sync.reason.reason, retryable: true };
    const show = (data: FakeData) => renderApp(data, "zh", createFakeApi(data));
    show({ ...testData, sync, failure });
    const rail = () => screen.getByRole("navigation", { name: "页面" });
    fireEvent.click(within(rail()).getByRole("button", { name: "资料" }));
    expect(await screen.findByText("暂时无法同步会话")).toBeTruthy();
    await waitFor(() => expect(screen.queryByLabelText("正在读取资料")).toBeNull());
    expect(screen.getAllByRole("button", { name: "重试" })).toHaveLength(1);
    cleanup();

    show({ ...testData, sync, failure: { kind: "failed", message: "database is locked" } });
    fireEvent.click(within(rail()).getByRole("button", { name: "资料" }));
    await screen.findByRole("button", { name: "详情" });
    expectTechnicalDetails("database is locked");
    expect(screen.getAllByRole("button", { name: "重试" })).toHaveLength(1);
  });

  it("shows an empty state only after a successful read", async () => {
    await openArtifactsPage({ ...testData, artifacts: [] });
    expect(await screen.findByText("还没有资料")).toBeTruthy();
    expect(screen.getByText(/会话中写入或发现的文档/)).toBeTruthy();
  });

  it("keeps technical details closed while retrying a failed sync", async () => {
    const reason = "no such table: idx.prompt_choice_alias";
    const data: FakeData = {
      ...testData,
      sync: failedSync(reason),
      failure: { kind: "store", reason: { code: "system", detail: reason }, retryable: true },
    };
    // The shell starts the sync again and says so.
    const api = createFakeApi(data, {
      retrySync: async () => {
        data.sync = { state: "starting" };
        api.announce(syncWrote);
      },
    });
    renderApp(data, "zh", api);
    showArtifacts();
    expect(await screen.findByText("暂时无法同步会话")).toBeTruthy();
    const toggle = screen.getByRole("button", { name: "详情" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText(reason)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(await screen.findByRole("button", { name: "读取 2 个 Agent，读取中…" })).toBeTruthy();
    expect(await screen.findByText("正在重新同步会话")).toBeTruthy();
    // Retrying keeps the same 「详情」, still closed, over the same words.
    expect(toggle.isConnected).toBe(true);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expectTechnicalDetails(reason);
    // The retry keeps its label and turns until the sync it started ends, taking no second press.
    const retry = screen.getByRole("button", { name: "重试" });
    expect(retry.getAttribute("aria-busy")).toBe("true");
    expect(retry.getAttribute("aria-disabled")).toBe("true");

    data.failure = { kind: "failed", message: "database is locked" };
    act(() => api.announce(syncWrote));
    expect(await screen.findByText("这次操作未能完成。请重试。")).toBeTruthy();
    expect(screen.queryByText("正在重新同步会话")).toBeNull();
    expectTechnicalDetails("database is locked");
  });
});

describe("artifact rows", () => {
  it("shows the type, directory and day of a file as the user knows them", () => {
    expect(extension("/w/report.MD", "document")).toBe("MD");
    expect(extension("/w/site/index", "web_page")).toBe("HTML");
    expect(directory("/w/app/docs/a.md", "/w/app")).toBe("docs/");
    expect(directory("/w/app/a.md", "/w/app")).toBe("");
    expect(directory("/w/app2/notes/a.md", "/w/app")).toBe("/w/app2/notes/");
    expect(directory("/w/app/docs/a.md", "/w/app/")).toBe("docs/");
    expect(directory("C:\\w\\app\\docs\\a.md", "C:\\w\\app\\")).toBe("docs\\");
    expect(directory("C:\\w\\app\\docs\\a.md", "C:\\w\\app")).toBe("docs\\");
    expect(directory("C:\\w\\a.md", "")).toBe("C:\\w\\");
    const now = new Date(2026, 10, 20, 9, 0);
    expect(dayOf(new Date(2026, 10, 20, 0, 5).getTime(), now)).toBe("today");
    expect(dayOf(new Date(2026, 10, 19, 23, 59).getTime(), now)).toBe("yesterday");
    expect(dayOf(new Date(2026, 10, 18, 12, 0).getTime(), now)).toBe("earlier");
    expect(dayOf(null, now)).toBe("earlier");
  });
});
