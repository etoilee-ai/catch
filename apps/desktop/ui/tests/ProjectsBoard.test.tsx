import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ConversationMatches, ProjectPurpose } from "../src/api";
import { syncWrote, testData } from "./fixture";
import { openProject, rail, renderApp } from "./renderApp";
import { afterWrite } from "./support/engine-answers";
import { createFakeApi, type FakeData } from "./support/fakeApi";
import { expectTechnicalDetails, sentenceText } from "./support/technicalDetails";

afterEach(cleanup);

const STOREFRONT = "/Users/dev/work/storefront";

/** Renders every project on the fake over `data`. */
function show(data: FakeData, api = createFakeApi(data)) {
  renderApp(data, "zh", api);
  return api;
}

it("waits for the first artifact read and reports a concrete reason if it later fails", async () => {
  const api = createFakeApi(testData);
  const read = api.listArtifacts;
  const listArtifacts = vi.spyOn(api, "listArtifacts").mockRejectedValue({ kind: "no_data_yet" });
  show(testData, api);
  await openProject("storefront");

  expect(await screen.findByText("登录页在 Safari 上白屏，帮我查一下原因。")).toBeTruthy();
  expect(listArtifacts).toHaveBeenCalledWith("/Users/dev/work/storefront");
  expect(screen.queryByText(/读不到资料/)).toBeNull();

  listArtifacts.mockRejectedValue({ kind: "store", reason: { code: "system", detail: "database is busy" } });
  act(() => api.announce(syncWrote));
  expect(
    await screen.findByText(
      "读不到资料：Catch 读写自己的数据时出错。请重试；如果一直出错，请重新打开 Catch。",
    ),
  ).toBeTruthy();

  listArtifacts.mockImplementation(read);
  fireEvent.click(within(screen.getByRole("alert")).getByRole("button", { name: "重试" }));
  expect(await screen.findByText("Safari 白屏排查记录")).toBeTruthy();
});

it("keeps same-named projects distinct across the rail, conversation search and preview", async () => {
  const groups = [
    { path: "examples/a/work", words: "任务一的对话" },
    { path: "examples/b/work", words: "任务二的对话" },
    { path: "alpha/origin", words: "第一个仓库的对话" },
    { path: "beta/origin", words: "第二个仓库的对话" },
    { path: "other/c/work", words: "普通项目的对话" },
  ];
  const projects = groups.map(({ path }) => ({
    ...testData.projects[0]!,
    id: `${testData.home}/${path}`,
    name: path.split("/").at(-1)!,
  }));
  const sessions = projects.map(({ id }, index) => ({
    ...testData.sessions[1]!,
    session_id: `grouping-${index}`,
    project_id: id,
    cwd: id,
    first_prompt: groups[index]!.words,
  }));
  const artifact = {
    ...testData.artifacts![0]!,
    title: "仓库资料",
    path: `${projects[2]!.id}/notes.md`,
    project_id: projects[2]!.id,
    agent: sessions[2]!.agent,
    session_id: sessions[2]!.session_id,
  };
  // What the engine finds for each word the user searches: the conversation it names.
  const searchConversations = (query: string): ConversationMatches[] => {
    const index = groups.findIndex(({ words }) => words.startsWith(query));
    return index === -1 ? [] : [{ session: sessions[index]!, matches: 1 }];
  };
  show({ ...testData, projects, sessions, artifacts: [artifact], searchConversations });

  const nav = within(rail());
  const main = within(screen.getByRole("main"));
  expect((await nav.findByRole("button", { name: "work（a）" })).title).toBe(projects[0]!.id);
  expect(nav.getByRole("button", { name: "work（b）" }).title).toBe(projects[1]!.id);
  expect(await main.findByText("任务一的对话")).toBeTruthy();
  expect(main.getByText("任务二的对话")).toBeTruthy();
  expect(main.getByText("普通项目的对话")).toBeTruthy();
  const search = main.getByRole("searchbox", { name: "搜索对话" });
  fireEvent.change(search, { target: { value: "任务二" } });
  await waitFor(() => {
    expect(main.queryByText("任务一的对话")).toBeNull();
    expect(main.getByText("任务二的对话")).toBeTruthy();
    expect(main.getByText("work（b）")).toBeTruthy();
  });
  fireEvent.change(search, { target: { value: "" } });
  expect(await main.findByText("任务一的对话")).toBeTruthy();

  await openProject("origin（alpha）");
  expect(await main.findByRole("heading", { name: "origin（alpha）" })).toBeTruthy();
  const firstProject = within(await main.findByRole("list", { name: "对话" }));
  expect(firstProject.getByText("第一个仓库的对话")).toBeTruthy();
  expect(firstProject.queryByText("第二个仓库的对话")).toBeNull();
  fireEvent.click(await firstProject.findByRole("button", { name: /^仓库资料/ }));
  const preview = within(await main.findByRole("region", { name: "资料预览" }));
  expect(preview.getByText("origin（alpha）").title).toBe(projects[2]!.id);
  await openProject("origin（beta）");
  expect(await main.findByRole("heading", { name: "origin（beta）" })).toBeTruthy();
  const secondProject = within(await main.findByRole("list", { name: "对话" }));
  expect(secondProject.getByText("第二个仓库的对话")).toBeTruthy();
});

it("offers the archive option only once both the list and its archived count have answered", async () => {
  // Nothing is archived: the count with archived conversations equals the list's own total.
  let release = () => {};
  const listed = new Promise<void>((resolve) => (release = resolve));
  show({
    ...testData,
    sessionPage: async (projectId, _agent, withArchived, limit) => {
      if (!withArchived) await listed;
      const sessions = testData.sessions.filter(
        (each) => projectId === null || each.project_id === projectId,
      );
      return { sessions: sessions.slice(0, limit), total: sessions.length };
    },
  });
  expect(await screen.findByRole("radio", { name: "今天" })).toBeTruthy();
  // The count answered and the list has not: a toggle drawn now would vanish under a keyboard user.
  await act(async () => {});
  expect(screen.queryByRole("button", { name: "更多选项" })).toBeNull();
  act(() => release());
  expect(await screen.findByText("登录页在 Safari 上白屏，帮我查一下原因。")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "更多选项" })).toBeNull();
});

describe("searching the projects page", () => {
  it("explains why the archive option is unavailable during search and keeps its selection", async () => {
    const [session, ...rest] = testData.sessions;
    const prompt = "归档的测试对话";
    const archived = { ...session!, first_prompt: prompt, archived: true };
    // As the engine lists them: the archived conversation only when archived ones are asked for.
    show({
      ...testData,
      sessions: [archived, ...rest],
      sessionPage: (projectId, _agent, withArchived, limit) => {
        const listed = (withArchived ? [archived, ...rest] : rest).filter(
          (each) => projectId === null || each.project_id === projectId,
        );
        return { sessions: listed.slice(0, limit), total: listed.length };
      },
    });
    const more = await screen.findByRole("button", { name: "更多选项" });
    fireEvent.keyDown(more, { key: "ArrowDown" });
    const option = screen.getByRole("menuitemcheckbox", { name: "显示已归档对话", checked: false });
    expect(document.activeElement).toBe(option);
    fireEvent.blur(option, { relatedTarget: null });
    expect(screen.getByRole("menuitemcheckbox", { name: "显示已归档对话" })).toBe(option);
    fireEvent.click(option);
    expect(await screen.findByText(prompt)).toBeTruthy();
    fireEvent.keyDown(option, { key: "Escape" });
    expect(document.activeElement).toBe(more);

    const search = screen.getByRole("searchbox", { name: "搜索对话" });
    fireEvent.change(search, { target: { value: prompt } });
    expect(await screen.findByText(`没有说过“${prompt}”`)).toBeTruthy();
    fireEvent.click(more);
    expect(screen.getByText("清空搜索后可用")).toBeTruthy();
    const disabled = screen.getByRole("menuitemcheckbox", { name: "显示已归档对话", checked: true });
    expect(disabled.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(disabled);
    expect(disabled.getAttribute("aria-checked")).toBe("true");
    expect(screen.queryByText(prompt, { exact: true })).toBeNull();

    fireEvent.change(search, { target: { value: "" } });
    expect(await screen.findByText(prompt)).toBeTruthy();
    expect(disabled.getAttribute("aria-disabled")).toBeNull();
  });

  it("lists every conversation a search found with all it found there, however far the list has read", async () => {
    // Sixty conversations of one project: the list reads fifty, the search finds the oldest.
    const [first] = testData.sessions;
    const sessions = Array.from({ length: 60 }, (_, index) => ({
      ...first!,
      session_id: `many-${index}`,
      first_prompt: `第 ${index} 次对话`,
      updated_at: (first!.updated_at ?? 0) - index * 60_000,
    }));
    const oldest = sessions.at(-1)!;
    const api = show({
      ...testData,
      sessions: [...sessions, ...testData.sessions.slice(1)],
      searchConversations: [{ session: oldest, matches: 73 }],
    });
    expect(await screen.findByText("第 0 次对话")).toBeTruthy();
    expect(screen.queryByText("第 59 次对话")).toBeNull();

    fireEvent.change(screen.getByRole("searchbox", { name: "搜索对话" }), { target: { value: "对话" } });
    const row = (await screen.findByText("第 59 次对话")).closest("li")!;
    expect(within(row).getByText("73 处")).toBeTruthy();
    expect(screen.queryByText("第 0 次对话")).toBeNull();
    expect(api.callsOf("searchConversations").at(-1)).toEqual(["对话"]);
  });
});

describe("a search that finds nothing to go by", () => {
  const cart = testData.sessions[1]!;

  /**
   * The app whose conversation search answers with `answer`, searched for 「购物车」, until the
   * returned function makes it find the cart conversation, as the engine does.
   */
  async function searching(answer: () => Promise<never>) {
    let fail = true;
    show({
      ...testData,
      searchConversations: () => (fail ? answer() : [{ session: cart, matches: 1 }]),
    });
    expect(await screen.findByText("登录页在 Safari 上白屏，帮我查一下原因。")).toBeTruthy();
    fireEvent.change(screen.getByRole("searchbox", { name: "搜索对话" }), { target: { value: "购物车" } });
    return () => (fail = false);
  }

  it("says why a search failed and searches again, without claiming nothing was said", async () => {
    const succeed = await searching(() => Promise.reject({ kind: "failed", message: "索引读不了" }));
    expect(await screen.findByText("没能搜索")).toBeTruthy();
    expect(screen.getByText("这次操作未能完成。请重试。")).toBeTruthy();
    // The index's own words stay behind 「详情」, closed.
    expectTechnicalDetails("索引读不了");
    expect(screen.queryByText(/没有说过/)).toBeNull();
    succeed();
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(await screen.findByRole("button", { name: /^给购物车加上数量上限/ })).toBeTruthy();
  });

  it("keeps what a search found when reading it again fails, and says so", async () => {
    let fail = false;
    const api = show({
      ...testData,
      searchConversations: () =>
        fail ? Promise.reject({ kind: "failed", message: "索引读不了" }) : [{ session: cart, matches: 1 }],
    });
    expect(await screen.findByText("登录页在 Safari 上白屏，帮我查一下原因。")).toBeTruthy();
    fireEvent.change(screen.getByRole("searchbox", { name: "搜索对话" }), { target: { value: "购物车" } });
    expect(await screen.findByRole("button", { name: /^给购物车加上数量上限/ })).toBeTruthy();

    // New data arrives and the search is read again, which fails.
    fail = true;
    act(() => api.announce(syncWrote));
    const problem = await screen.findByText(/没能刷新搜索结果。请重试。/);
    expect(screen.getByRole("button", { name: /^给购物车加上数量上限/ })).toBeTruthy();
    expect(screen.queryByText("没能搜索")).toBeNull();
    fail = false;
    fireEvent.click(within(problem).getByRole("button", { name: "重试" }));
    await waitFor(() => expect(screen.queryByText(/没能刷新搜索结果/)).toBeNull());
  });

  it("shows the reading while the first sync has stored nothing to search", async () => {
    await searching(() => Promise.reject({ kind: "no_data_yet" }));
    expect(await screen.findByLabelText("正在读取会话")).toBeTruthy();
    expect(screen.queryByText(/没有说过/)).toBeNull();
  });
});

describe("a project's colour band", () => {
  /** Opens the description editor for storefront. */
  async function editPurpose() {
    await openProject("storefront");
    fireEvent.click(await screen.findByRole("button", { name: "编辑项目描述" }));
    return screen.getByRole("form", { name: "编辑项目描述" });
  }

  /** How storefront's purpose reads once the user wrote `text`, or what Catch finds for `null`. */
  function purposeOf(data: FakeData, text: string | null) {
    const found: ProjectPurpose = text === null ? readme : { text, source: "edited" };
    data.overviews = { ...data.overviews, [STOREFRONT]: { ...data.overviews?.[STOREFRONT], purpose: found } };
    data.projects = data.projects.map((each) => (each.id === STOREFRONT ? { ...each, purpose: text } : each));
  }
  const readme = testData.overviews![STOREFRONT]!.purpose!;

  it("sets a project's description and can restore what Catch finds", async () => {
    const data: FakeData = { ...testData };
    // What the engine stores for each save: the words trimmed, then blank words put back the README's.
    const stored = ["卖咖啡豆的网店", null];
    const api = afterWrite(createFakeApi(data), "changeProject", () => purposeOf(data, stored.shift()!));
    show(data, api);
    const form = await editPurpose();
    const input = within(form).getByRole("textbox", { name: "这是做什么的" });
    // It starts from the words shown, here the README's.
    expect(input).toHaveProperty("value", "网店前端：商品页、购物车和结算。");
    fireEvent.change(input, { target: { value: " 卖咖啡豆的网店 " } });
    fireEvent.submit(form);
    await waitFor(() => expect(screen.queryByRole("form", { name: "编辑项目描述" })).toBeNull());
    expect(screen.getByTitle("你写的").textContent).toBe("卖咖啡豆的网店");

    const again = await editPurpose();
    fireEvent.change(within(again).getByRole("textbox", { name: "这是做什么的" }), {
      target: { value: " " },
    });
    fireEvent.submit(again);
    expect((await screen.findByTitle("取自 README 的第一段")).textContent).toBe(
      "网店前端：商品页、购物车和结算。",
    );
    // The words are sent trimmed, and blank words as none.
    expect(api.callsOf("changeProject").map(([id, changes]) => [id, changes])).toEqual([
      [STOREFRONT, [{ kind: "purpose", value: "卖咖啡豆的网店" }]],
      [STOREFRONT, [{ kind: "purpose", value: null }]],
    ]);
  });

  it("opens the purpose for editing only once it is read, and writes nothing when saved untouched", async () => {
    const data: FakeData = { ...testData };
    purposeOf(data, "卖咖啡豆的网店");
    let release = () => {};
    const overview = new Promise<void>((resolve) => (release = resolve));
    const api = createFakeApi(data);
    const read = api.projectOverview;
    vi.spyOn(api, "projectOverview").mockImplementation(async (projectId) => {
      await overview;
      return read(projectId);
    });
    show(data, api);
    await openProject("storefront");
    // Before the purpose is read there is no invitation to write one, and nothing to edit.
    expect(await screen.findByRole("status", { name: "正在读取项目描述" })).toBeTruthy();
    expect(screen.queryByText("写一句它是做什么的")).toBeNull();
    const edit = screen.getByRole("button", { name: "编辑项目描述" });
    expect(edit.hasAttribute("disabled")).toBe(true);
    release();
    await waitFor(() => expect(edit.hasAttribute("disabled")).toBe(false));
    fireEvent.click(edit);
    const form = screen.getByRole("form", { name: "编辑项目描述" });
    expect(within(form).getByRole("textbox", { name: "这是做什么的" })).toHaveProperty(
      "value",
      "卖咖啡豆的网店",
    );
    fireEvent.submit(form);
    expect(screen.queryByRole("form", { name: "编辑项目描述" })).toBeNull();
    expect(api.callsOf("changeProject")).toEqual([]);
  });

  it("says why a purpose was not saved, keeps what was typed, sends it once and saves on a retry", async () => {
    const data: FakeData = {
      ...testData,
      writeFailure: { kind: "failed", message: "另一个 Catch 正在写入" },
    };
    const api = afterWrite(createFakeApi(data), "changeProject", () => purposeOf(data, "卖咖啡豆的网店"));
    const calls = () => api.callsOf("changeProject").map(([, changes]) => changes);
    show(data, api);
    const form = await editPurpose();
    fireEvent.change(within(form).getByRole("textbox", { name: "这是做什么的" }), {
      target: { value: "卖咖啡豆的网店" },
    });
    fireEvent.submit(form);
    expect(sentenceText(await within(form).findByRole("alert"))).toBe("没能保存。请重试。");
    expect(within(form).getByRole("textbox", { name: "这是做什么的" })).toHaveProperty(
      "value",
      "卖咖啡豆的网店",
    );
    expect(calls()).toEqual([[{ kind: "purpose", value: "卖咖啡豆的网店" }]]);

    delete data.writeFailure;
    fireEvent.submit(form);
    expect((await screen.findByTitle("你写的")).textContent).toBe("卖咖啡豆的网店");
  });

  it("offers no purpose to edit for unclassified conversations", async () => {
    show(testData);
    await openProject(/未归类/);
    expect(await screen.findByText(/不属于任何项目的目录/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "编辑项目描述" })).toBeNull();
  });
});

it("shows no artifact count or empty timeline before they are read, and the real ones after", async () => {
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  // The band's count is the overview's, as the engine counts storefront's artifacts.
  const data: FakeData = {
    ...testData,
    overviews: { [STOREFRONT]: { ...testData.overviews?.[STOREFRONT], artifact_count: 2 } },
  };
  const api = createFakeApi(data);
  const { listArtifacts, sessionActivity } = api;
  vi.spyOn(api, "listArtifacts").mockImplementation(async (projectId) => {
    await held;
    return listArtifacts(projectId);
  });
  vi.spyOn(api, "sessionActivity").mockImplementation(async (since, until, projectId) => {
    await held;
    return sessionActivity(since, until, projectId);
  });
  show(data, api);
  await openProject("storefront");
  expect(await screen.findByRole("status", { name: "正在读取资料数 · 正在读取时间线" })).toBeTruthy();
  expect(screen.queryByText(/0 份资料/)).toBeNull();
  release();
  await waitFor(() => expect(screen.queryByRole("status", { name: /正在读取资料数/ })).toBeNull());
  expect(screen.getAllByText(/份资料/).length).toBeGreaterThan(0);
});

describe("today's timeline", () => {
  afterEach(() => vi.useRealTimers());

  /** The app at noon on 17 November, with the first conversation active in `spans` (as hours of the day). */
  function at(spans: [number, number][]) {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 10, 17, 12, 0));
    const day = new Date(2026, 10, 17).getTime();
    const [first] = testData.sessions;
    show({
      ...testData,
      sessionSpans: [
        {
          agent: first!.agent,
          session_id: first!.session_id,
          spans: spans.map(([start, end]) => ({
            start: day + start * 3_600_000,
            end: day + end * 3_600_000,
          })),
        },
      ],
    });
    return first!;
  }

  /** The row of the first conversation, once its bars are drawn. */
  async function row() {
    const name = await screen.findByText("登录页在 Safari 上白屏，帮我查一下原因。");
    const found = name.closest("li")!;
    await waitFor(() => expect(found.querySelector(".timeline-capsule")).not.toBeNull());
    return found;
  }

  it("starts early enough for this morning's activity, whatever ran yesterday", async () => {
    at([
      [-10, -9],
      [6.5, 7.25],
    ]);
    const found = await row();
    expect(within(found).queryByText("← 更早")).toBeNull();
  });

  it("draws a stretch that crossed midnight from 0:00", async () => {
    at([[-0.5, 0.75]]);
    const found = await row();
    expect(within(found).queryByText("← 更早")).toBeNull();
    expect(screen.getByText("1:00")).toBeTruthy();
  });
});
