import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Session } from "../src/api";
import { failedSync, searchResults, highlights, syncWrote, testData } from "./fixture";
import { openProject, rail, renderApp } from "./renderApp";
import { createFakeApi, type FakeData } from "./support/fakeApi";
import { expectTechnicalDetails } from "./support/technicalDetails";

afterEach(cleanup);

const STOREFRONT = "/Users/dev/work/storefront";
const BILLING = "/Users/dev/work/billing";

/** Renders every project on the fake over `data`. */
function show(data: FakeData, locale: "zh" | "en" = "zh", api = createFakeApi(data)) {
  renderApp(data, locale, api);
  return api;
}

/**
 * testData's sessions with `count` older ones of the first session's project, in the engine's
 * order: storefront's two newest conversations, then the earlier ones, then the other projects'.
 */
function withEarlier(count: number): Session[] {
  const [first, second, ...rest] = testData.sessions;
  const earlier = Array.from({ length: count }, (_, index) => ({
    ...first!,
    session_id: `earlier-${index + 1}`,
    first_prompt: `早先的对话 ${index + 1}`,
    updated_at: (first!.updated_at ?? 0) - (index + 1) * 3_600_000,
  }));
  return [first!, second!, ...earlier, ...rest];
}

/**
 * `sessions` as the engine lists them: those of the project and agent asked for, the archived ones
 * only when asked for, in the order given.
 */
function listing(sessions: Session[]): FakeData["sessionPage"] {
  return (projectId, agent, archived, limit) => {
    const found = sessions.filter(
      (session) =>
        (projectId === null || session.project_id === projectId) &&
        (agent === null || session.agent === agent) &&
        (archived || !session.archived),
    );
    return { sessions: found.slice(0, limit), total: found.length };
  };
}

/** The development data with a Codex conversation of the first project that was archived in Codex. */
function withArchived(): FakeData {
  const [first] = testData.sessions;
  if (first === undefined) throw new Error("the development data has sessions");
  const archived = {
    ...first,
    agent: "codex",
    session_id: "archived-1",
    first_prompt: "把旧的优惠券接口删掉",
    updated_at: (first.updated_at ?? 0) - 3_600_000,
    archived: true,
  };
  const sessions = [...testData.sessions, archived];
  return { ...testData, sessions, sessionPage: listing(sessions) };
}

/** A project with one conversation, as a sync that ran after the project list was read finds it. */
function addHandbook(data: FakeData) {
  const handbook = "/Users/dev/work/handbook";
  const [project] = data.projects;
  const [session] = data.sessions;
  if (project === undefined || session === undefined) throw new Error("the development data has both");
  data.projects = [...data.projects, { ...project, id: handbook, name: "handbook" }];
  data.sessions = [...data.sessions, { ...session, session_id: "h1", project_id: handbook, cwd: handbook }];
}

/** What a search finds for each project name the tests type: the project of that name, if listed. */
function findingProjects(data: FakeData): FakeData["search"] {
  return (query) =>
    searchResults({
      projects: data.projects
        .filter((project) => project.name === query)
        .map((project) => ({ project, highlights: highlights(project.name, query) })),
    });
}

describe("projects page", () => {
  it("lists projects and the sessions of the one chosen", async () => {
    show(testData);
    await openProject("storefront");
    // A conversation's button is named by its first sentence, which shows whole on hover.
    const sentence = "登录页在 Safari 上白屏，帮我查一下原因。";
    const row = await screen.findByRole("button", { name: /^登录页在 Safari 上白屏/ });
    expect(row.title).toBe(`第一句：${sentence}`);
    expect(screen.queryByRole("button", { name: /再记录排查过程/ })).toBeNull();
    expect(screen.getByTitle("4 轮 · 30 分钟").textContent).toBe("4 轮 · 30 分钟");
    expect(screen.getByTitle("3 轮 · 30 分钟").textContent).toBe("3 轮 · 30 分钟");
    expect(screen.getByText("5分钟前")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /未归类/ }));
    expect(await screen.findByText("（没有文字输入）")).toBeTruthy();
  });

  it("says what a project is for, whose words those are, and what it holds", async () => {
    // As the engine reads them: storefront's README and artifacts, billing's first words.
    show({
      ...testData,
      overviews: {
        [STOREFRONT]: {
          ...testData.overviews![STOREFRONT],
          started_at: testData.sessions[1]!.started_at,
          artifact_count: 2,
        },
        [BILLING]: { purpose: { text: "把发票导出改成按月分组", source: "first_prompt" } },
      },
    });
    await openProject("storefront");
    const purpose = await screen.findByText("网店前端：商品页、购物车和结算。");
    expect(purpose.getAttribute("title")).toBe("取自 README 的第一段");
    expect(screen.getByText(/^.+开始 · Claude Code、Codex · 2 个对话 · 2 份资料$/)).toBeTruthy();

    // Without a README, the first thing the user said there; unclassified conversations share none.
    fireEvent.click(screen.getByRole("button", { name: /billing/ }));
    const firstWords = await screen.findByTitle("你在这个项目里说的第一句话");
    expect(firstWords.textContent).toBe("把发票导出改成按月分组");
    fireEvent.click(screen.getByRole("button", { name: /未归类/ }));
    expect(await screen.findByText("在主目录、桌面等不属于任何项目的目录里开始的对话。")).toBeTruthy();
  });

  it("copies a project as context and says how many secrets were masked", async () => {
    const markdown = "# /Users/dev/work/storefront\n\n- 登录页在 Safari 上白屏\n";
    const data: FakeData = {
      ...testData,
      projectContext: { markdown, masked: 2 },
      clipboard: [],
      copyFailure: "剪贴板被占用",
    };
    const api = show(data);
    await openProject("storefront");
    const copy = await screen.findByRole("button", { name: "复制上下文" });
    fireEvent.click(copy);
    expect(await screen.findByText("没能复制：剪贴板被占用")).toBeTruthy();

    // The same button tries again.
    data.copyFailure = undefined;
    fireEvent.click(copy);
    expect(await screen.findByText("已打码 2 处，粘贴前请检查")).toBeTruthy();
    expect(data.clipboard).toEqual([markdown]);
    expect(api.callsOf("projectContext").at(-1)).toEqual([STOREFRONT, "zh"]);
  });

  it("stays on the project shown when a refresh puts another one first", async () => {
    const data: FakeData = { ...testData };
    const api = show(data);
    await openProject("storefront");
    expect(await screen.findByRole("heading", { name: "storefront" })).toBeTruthy();

    // Billing becomes the most recently active project, which the engine lists first.
    const [storefront, billing, ...rest] = data.projects;
    data.projects = [{ ...billing!, last_activity: Date.now() }, storefront!, ...rest];
    act(() => api.announce(syncWrote));
    const list = within(rail()).getByRole("list", { name: "项目" });
    // The first row is every project's; the projects follow, most recently active first.
    await waitFor(() => expect(within(list).getAllByRole("button")[1]?.textContent).toMatch(/^billing/));
    expect(screen.getByRole("heading", { name: "storefront" })).toBeTruthy();
  });

  it("opens a project a search found that the list read before did not have", async () => {
    const data: FakeData = { ...testData };
    data.search = findingProjects(data);
    show(data);
    await openProject("storefront");
    expect(await screen.findByRole("heading", { name: "storefront" })).toBeTruthy();

    // A sync finds a new project after the project list was read.
    addHandbook(data);
    fireEvent.click(screen.getByRole("button", { name: "搜索" }));
    fireEvent.change(screen.getByRole("searchbox", { name: "搜索内容" }), { target: { value: "handbook" } });
    const found = await within(screen.getByRole("main")).findByRole("list", { name: "项目" });
    fireEvent.click(within(found).getByRole("button", { name: /handbook/ }));
    expect(await screen.findByRole("heading", { name: "handbook" })).toBeTruthy();
  });

  it("keeps a project a search found when the list cannot be read again, with the reason and a retry", async () => {
    const data: FakeData = { ...testData };
    data.search = findingProjects(data);
    let listFailure: unknown;
    const api = createFakeApi(data);
    const listProjects = api.listProjects;
    vi.spyOn(api, "listProjects").mockImplementation(() =>
      listFailure === undefined ? listProjects() : Promise.reject(listFailure),
    );
    show(data, "zh", api);
    await openProject("storefront");
    expect(await screen.findByRole("heading", { name: "storefront" })).toBeTruthy();

    addHandbook(data);
    fireEvent.click(screen.getByRole("button", { name: "搜索" }));
    fireEvent.change(screen.getByRole("searchbox", { name: "搜索内容" }), { target: { value: "handbook" } });
    const found = await within(screen.getByRole("main")).findByRole("list", { name: "项目" });
    listFailure = { kind: "failed", message: "index.db is locked" };
    fireEvent.click(within(found).getByRole("button", { name: /handbook/ }));
    expect(await screen.findByText("这次操作未能完成。请重试。")).toBeTruthy();
    expectTechnicalDetails("index.db is locked");
    expect(screen.queryByText(/^没找到项目/)).toBeNull();

    listFailure = undefined;
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(await screen.findByRole("heading", { name: "handbook" })).toBeTruthy();
  });

  it("says when a project a search found is gone, and shows every project", async () => {
    const data: FakeData = { ...testData };
    data.search = findingProjects(data);
    show(data);
    fireEvent.click(await screen.findByRole("button", { name: "搜索" }));
    fireEvent.change(screen.getByRole("searchbox", { name: "搜索内容" }), { target: { value: "billing" } });
    const found = await within(screen.getByRole("main")).findByRole("list", { name: "项目" });

    // Merged into another project before the user opens it.
    data.projects = data.projects.filter((project) => project.name !== "billing");
    fireEvent.click(within(found).getByRole("button", { name: /billing/ }));
    expect(await screen.findByRole("heading", { name: "全部项目" })).toBeTruthy();
    expect(
      screen.getByText("没找到项目 /Users/dev/work/billing，它可能已被隐藏或合并。下面是全部项目。"),
    ).toBeTruthy();

    // Choosing a project puts the note away.
    await openProject("storefront");
    expect(screen.queryByText(/^没找到项目/)).toBeNull();
  });

  it("copies nothing when the project is left before its context is read", async () => {
    let finishReading = () => {};
    const data: FakeData = {
      ...testData,
      clipboard: [],
      projectContext: () =>
        new Promise((resolve) => {
          finishReading = () => resolve({ markdown: "# /Users/dev/work/storefront\n", masked: 0 });
        }),
    };
    show(data);
    await openProject("storefront");
    fireEvent.click(await screen.findByRole("button", { name: "复制上下文" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "复制上下文" }).getAttribute("aria-busy")).toBe("true"),
    );
    fireEvent.click(screen.getByRole("button", { name: /billing/ }));
    expect(await screen.findByRole("heading", { name: "billing" })).toBeTruthy();

    finishReading();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(data.clipboard).toEqual([]);
  });

  it("folds code in what the user said, in a conversation's name and in a project's purpose", async () => {
    const prompt = "```ts\nconst a = 1;\nconst b = 2;\n```\n这段为什么报错，帮我看看";
    const sessions = testData.sessions.map((session) =>
      session.project_id === BILLING ? { ...session, first_prompt: prompt } : session,
    );
    // The engine reads billing's purpose from those first words.
    show({
      ...testData,
      sessions,
      overviews: { [BILLING]: { purpose: { text: prompt, source: "first_prompt" } } },
    });
    await openProject("billing");
    const list = await screen.findByRole("list", { name: "对话" });
    expect(await within(list).findByText("‹代码 2 行› 这段为什么报错，帮我看看")).toBeTruthy();
    const purpose = await screen.findByTitle("你在这个项目里说的第一句话");
    expect(purpose.textContent).toBe("‹代码 2 行› 这段为什么报错，帮我看看");
  });

  it("says every conversation is archived rather than that none were found, and shows them on request", async () => {
    const archivedOnly = withArchived().sessions.filter((session) => session.archived);
    // Every conversation is archived, so the engine lists no project.
    show({ ...testData, projects: [], sessions: archivedOnly, sessionPage: listing(archivedOnly) });
    expect(await screen.findByText("对话都已归档")).toBeTruthy();
    expect(
      screen.getByText("这里的 1 个对话都已在它们的 Agent 里归档，默认不显示。勾选「显示已归档」就能看到。"),
    ).toBeTruthy();
    expect(screen.queryByText("还没有找到对话")).toBeNull();
    expect(screen.queryByText("把旧的优惠券接口删掉")).toBeNull();

    fireEvent.click(screen.getByRole("checkbox", { name: "显示已归档" }));
    const row = (await screen.findByText("把旧的优惠券接口删掉")).closest("li");
    expect(row && within(row).getByText("已归档")).toBeTruthy();
  });

  it("reads a project's earlier conversations a page at a time, to the oldest", async () => {
    const data: FakeData = { ...testData, sessions: withEarlier(51) };
    const api = show(data);
    // The list's reads; another read counts the archived conversations it leaves out.
    const reads = () =>
      api
        .callsOf("listSessions")
        .filter(([, , archived]) => !archived)
        .map(([projectId, , , limit]) => [projectId, limit]);
    await openProject("storefront");
    // The first page: the project's two newest conversations and the 48 after them.
    expect(await screen.findByText("早先的对话 48")).toBeTruthy();
    expect(screen.getByRole("button", { name: /^给购物车加上数量上限/ })).toBeTruthy();
    expect(screen.queryByText("早先的对话 49")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "显示更早的对话（还有 3 个）" }));
    expect(await screen.findByText("早先的对话 51")).toBeTruthy();

    // Another project and back: the list keeps the earlier conversations it had read.
    await openProject("billing");
    expect(await screen.findByText("把发票导出改成按月分组")).toBeTruthy();
    const before = reads().length;
    await openProject("storefront");
    expect(await screen.findByText("早先的对话 51")).toBeTruthy();
    // Long enough for the refresh on return to have landed: one read, of the rows it had shown.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.getByText("早先的对话 51")).toBeTruthy();
    expect(reads().slice(before)).toEqual([[STOREFRONT, 53]]);
    expect(screen.getByText("登录页在 Safari 上白屏，帮我查一下原因。")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /显示更早的对话/ })).toBeNull();
  });

  it("shows every project's conversations together, and one project's chosen there", async () => {
    show(testData);
    // The app opens on every project, which the rail's first row also shows.
    expect(await screen.findByRole("heading", { name: "全部项目" })).toBeTruthy();
    expect(await screen.findByText("把发票导出改成按月分组")).toBeTruthy();
    expect(screen.getByText("登录页在 Safari 上白屏，帮我查一下原因。", { exact: true })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "所有项目" }));
    fireEvent.click(within(screen.getByRole("menu")).getByRole("menuitemradio", { name: /^billing/ }));
    expect(await screen.findByRole("heading", { name: "billing" })).toBeTruthy();
    expect(screen.queryByText("登录页在 Safari 上白屏，帮我查一下原因。", { exact: true })).toBeNull();
    expect(screen.queryByRole("button", { name: "所有项目" })).toBeNull();
  });

  it("shows one agent's conversations, and says when it has none here", async () => {
    show(testData);
    await openProject("storefront");
    expect(await screen.findByRole("button", { name: /^给购物车加上数量上限/ })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "所有 Agent" }));
    fireEvent.click(within(screen.getByRole("menu")).getByRole("menuitemradio", { name: "Codex" }));
    expect(await screen.findByRole("button", { name: /^给购物车加上数量上限/ })).toBeTruthy();
    expect(screen.queryByText("登录页在 Safari 上白屏，帮我查一下原因。", { exact: true })).toBeNull();

    // The filter stays as the user moves to a project without Codex conversations.
    await openProject("billing");
    expect(await screen.findByText("这里没有 Codex 的对话")).toBeTruthy();
  });

  it("leaves conversations archived in their agent out until asked, then marks them", async () => {
    show(withArchived());
    await openProject("storefront");
    expect(await screen.findByRole("button", { name: /^给购物车加上数量上限/ })).toBeTruthy();
    expect(screen.queryByText("把旧的优惠券接口删掉")).toBeNull();
    expect(screen.getByText(/ · 2 个对话 · /)).toBeTruthy();
    fireEvent.click(await screen.findByRole("button", { name: "更多选项" }));
    fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "显示已归档对话", checked: false }));
    const archived = (await screen.findByText("把旧的优惠券接口删掉")).closest("li");
    expect(archived && within(archived).getByText("已归档")).toBeTruthy();
    const current = screen.getByRole("button", { name: /^给购物车加上数量上限/ }).closest("li");
    expect(current && within(current).queryByText("已归档")).toBeNull();
    expect(screen.getByText(/ · 2 个对话 · /)).toBeTruthy();

    fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "显示已归档对话", checked: true }));
    await waitFor(() => expect(screen.queryByText("把旧的优惠券接口删掉")).toBeNull());
  });

  it("names the archived filter and mark in English", async () => {
    show(withArchived(), "en");
    fireEvent.click(await screen.findByRole("button", { name: "More options" }));
    fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "Show archived conversations" }));
    const row = (await screen.findByText("把旧的优惠券接口删掉")).closest("li")!;
    expect(within(row).getByText("Archived")).toBeTruthy();
  });

  it("keeps readable projects visible when another source fails", async () => {
    show({
      ...testData,
      sync: failedSync("projects: Permission denied"),
    });
    expect(await screen.findByText("同步未完成")).toBeTruthy();
    expect(await screen.findByRole("heading", { name: "全部项目" })).toBeTruthy();
  });

  it("retries a sync that failed before the store opened", async () => {
    const sync = failedSync("File exists (os error 17)");
    const failure = { kind: "store", reason: sync.reason.reason, retryable: true };
    const data: FakeData = { ...testData, sync, failure };
    // The shell starts the sync again and says what changed.
    const api = createFakeApi(data, { retrySync: async () => api.announce(syncWrote) });
    show(data, "zh", api);
    const problem = await screen.findByText("暂时无法同步会话");
    // With nothing else to show, the page area must carry the reason and the retry.
    expect(problem.closest("main")).not.toBeNull();
    expect(screen.queryByLabelText("正在读取会话")).toBeNull();

    delete data.failure;
    data.sync = testData.sync;
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(await screen.findByRole("heading", { name: "全部项目" })).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("still shows a read error that differs from the sync failure", async () => {
    show({
      ...testData,
      sync: failedSync("File exists (os error 17)"),
      failure: { kind: "failed", message: "database disk image is malformed" },
    });
    expect(await screen.findByText("同步未完成")).toBeTruthy();
    expect(await screen.findByText("这次操作未能完成。请重试。")).toBeTruthy();
    expectTechnicalDetails("database disk image is malformed");
    expect(screen.getAllByRole("button", { name: "重试" })).toHaveLength(1);
  });

  it("explains a failed read and offers a retry", async () => {
    show({ ...testData, failure: { kind: "failed", message: "database is locked" } });
    expect(await screen.findByText("这次操作未能完成。请重试。")).toBeTruthy();
    expectTechnicalDetails("database is locked");
    expect(screen.getByRole("button", { name: "重试" })).toBeTruthy();
  });
});
