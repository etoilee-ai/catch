import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { endedTurn, failedSync, liveTurn, syncWrote, testData } from "./fixture";
import { rail, renderApp } from "./renderApp";
import { afterWrite } from "./support/engine-answers";
import { createFakeApi, type FakeData } from "./support/fakeApi";
import { expectTechnicalDetails } from "./support/technicalDetails";

afterEach(cleanup);

const now = Date.now();

/** One conversation in each state, in the order the engine lists them: the most urgent first. */
function data(): FakeData {
  const working = liveTurn("s3", 1);
  const asking = liveTurn("s4", 20, { kind: "form", title: "用哪个数据库？" });
  return {
    ...testData,
    runtimes: [working.runtime, asking.runtime],
    attention: [
      asking.row,
      endedTurn("s2", { kind: "failed", reason: { code: "request_failed", detail: "rate limit" } }, 10),
      endedTurn("s1", { kind: "finished" }, 3),
      working.row,
    ],
  };
}

/**
 * The fake over `scenario`, where a conversation the user ignored or viewed leaves 要处理, as the
 * engine lists it once the write lands.
 */
function puttingAside(scenario: FakeData) {
  const aside = (agent: string, sessionId: string) => {
    scenario.attention = scenario.attention?.filter(
      (entry) => !(entry.agent === agent && entry.session_id === sessionId),
    );
  };
  return afterWrite(afterWrite(createFakeApi(scenario), "ignoreChat", aside), "viewChat", aside);
}

/** Renders the home page on the fake over `scenario`. */
function show(scenario: FakeData, api = puttingAside(scenario)) {
  renderApp(scenario, "zh", api, "home");
  return api;
}

function attention() {
  return screen.findByRole("list", { name: /^要处理/ });
}

function row(list: HTMLElement, title: RegExp) {
  return within(list)
    .getAllByRole("listitem")
    .find((each) => title.test(each.textContent ?? ""))!;
}

describe("要处理 on the home page", () => {
  it("lists what needs the user in the engine's order, each with its state and why", async () => {
    show(data());
    const list = await attention();
    const rows = within(list).getAllByRole("listitem");
    expect(rows.map((each) => each.querySelector(".home-attention-state")?.textContent)).toEqual([
      "等你回答",
      "失败了",
      "完成了",
      "进行中",
    ]);
    expect(rows[0]?.textContent).toContain("在问你：用哪个数据库？");
    expect(rows[1]?.textContent).toContain("给购物车加上数量上限");
    expect(rows[1]?.textContent).toContain("storefront · Codex");
    // The agent's own words stay out of the row; the row says it in Catch's.
    expect(rows[1]?.textContent).toContain("出错：Agent 已结束请求。");
    expect(rows[1]?.textContent).not.toContain("rate limit");
    expect(screen.getByRole("heading", { name: "要处理 4" })).toBeTruthy();
  });

  it("names a conversation without words as such, and only one not read yet as unread", async () => {
    const unread = {
      agent: "codex",
      session_id: "not-indexed",
      state: { kind: "finished" },
      at: now,
      runtime_id: null,
    } as const;
    show({ ...testData, attention: [endedTurn("s4", { kind: "finished" }, 3), unread] });
    const list = await attention();
    expect(within(list).getByRole("button", { name: "打开「（没有文字输入）」" })).toBeTruthy();
    expect(within(list).getByRole("button", { name: "打开「Catch 还没读到这个对话的记录」" })).toBeTruthy();
  });

  it("is not there when nothing needs the user", async () => {
    show({ ...testData });
    expect(await screen.findByRole("heading", { name: "项目活动" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: /^要处理/ })).toBeNull();
  });

  // Which conversations of a hidden project stay is the engine's rule (catch_engine::attention and
  // fixtures/ui-contract); the home page shows what it lists even with no project to list.
  it("still shows 要处理 when every project is hidden", async () => {
    const asking = liveTurn("s3", 5, { kind: "permission", title: "运行 npm test" });
    // As the engine lists them: every project is hidden, so none shows.
    show({
      ...testData,
      projects: [],
      hiddenProjects: testData.projects.filter((each) => each.id !== ""),
      runtimes: [asking.runtime],
      attention: [asking.row],
    });
    const list = await attention();
    expect(
      within(list)
        .getAllByRole("listitem")
        .map((each) => each.textContent),
    ).toEqual([expect.stringContaining("请求权限：运行 npm test")]);
  });

  it("puts an ended conversation aside, but never one whose agent waits or works", async () => {
    const api = show(data());
    const list = await attention();
    const waiting = row(list, /用哪个数据库/);
    const running = row(list, /发票/);
    expect(within(waiting).queryByRole("button", { name: /^忽略/ })).toBeNull();
    expect(within(running).queryByRole("button", { name: /^忽略/ })).toBeNull();
    fireEvent.click(within(list).getByRole("button", { name: "忽略「给购物车加上数量上限」" }));
    await waitFor(() => expect(within(list).queryByText(/给购物车加上数量上限/)).toBeNull());
    expect(within(list).getAllByRole("listitem")).toHaveLength(3);
    expect(api.callsOf("ignoreChat")).toEqual([["codex", "s2"]]);
  });

  it("keeps each ignored conversation's button off until its own write is done", async () => {
    const scenario = data();
    const api = puttingAside(scenario);
    const writes: (() => void)[] = [];
    const write = api.ignoreChat;
    vi.spyOn(api, "ignoreChat").mockImplementation(
      (agent, sessionId) =>
        new Promise((resolve) => writes.push(() => void write(agent, sessionId).then(resolve))),
    );
    const reads = vi.spyOn(api, "attentionList");
    show(scenario, api);
    const list = await attention();
    const failed = within(list).getByRole("button", { name: "忽略「给购物车加上数量上限」" });
    const finished = within(list).getByRole("button", { name: /^忽略「登录页在 Safari 上白屏/ });
    fireEvent.click(failed);
    fireEvent.click(finished);
    await waitFor(() => expect(writes).toHaveLength(2));
    // The connection closing reads 要处理 anew, into new objects, while both writes wait.
    const before = reads.mock.calls.length;
    // Closing the connection ends its turn, which the engine then no longer lists as running.
    scenario.runtimes = scenario.runtimes?.filter((each) => each.runtime_id !== "live-s3");
    scenario.attention = scenario.attention?.filter((entry) => entry.session_id !== "s3");
    await api.chatClose("live-s3");
    await waitFor(() => expect(reads.mock.calls.length).toBeGreaterThan(before));
    for (const name of ["忽略「给购物车加上数量上限」", /^忽略「登录页在 Safari 上白屏/]) {
      expect(within(list).getByRole("button", { name }).hasAttribute("disabled")).toBe(true);
    }
    for (const done of writes) done();
    await waitFor(() => expect(within(list).getAllByRole("listitem")).toHaveLength(1));
  });

  it("keeps saying why an ignore failed while the project table finishes loading", async () => {
    const scenario = data();
    const api = createFakeApi(scenario);
    const listProjects = api.listProjects;
    let loaded: () => void = () => {};
    vi.spyOn(api, "listProjects").mockImplementation(
      () => new Promise((resolve) => (loaded = () => void listProjects().then(resolve))),
    );
    vi.spyOn(api, "ignoreChat").mockRejectedValue({ kind: "failed", message: "database is locked" });
    show(scenario, api);
    const list = await attention();
    fireEvent.click(within(list).getByRole("button", { name: "忽略「给购物车加上数量上限」" }));
    expect((await screen.findByRole("alert")).textContent).toContain(
      "没能忽略「给购物车加上数量上限」。请重试。",
    );
    loaded();
    expect(await screen.findByRole("heading", { name: "项目活动" })).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toContain("没能忽略");
  });

  it("names the conversation whose ignore failed and clears the error when it leaves the list", async () => {
    const scenario = data();
    const api = createFakeApi(scenario);
    vi.spyOn(api, "ignoreChat").mockRejectedValue({ kind: "failed", message: "database is locked" });
    show(scenario, api);
    const list = await attention();
    fireEvent.click(within(list).getByRole("button", { name: "忽略「给购物车加上数量上限」" }));
    expect((await screen.findByRole("alert")).textContent).toContain("给购物车加上数量上限");

    // Another process puts it aside, and the engine no longer lists it.
    scenario.attention = scenario.attention?.filter((entry) => entry.session_id !== "s2");
    act(() => api.announce(syncWrote));
    await waitFor(() => expect(within(list).getAllByRole("listitem")).toHaveLength(3));
    expect(screen.queryByText(/database is locked/)).toBeNull();
  });

  it("opens a conversation beside its project, and having it open is seeing how it ended", async () => {
    const api = puttingAside(data());
    const viewChat = vi.spyOn(api, "viewChat");
    show(data(), api);
    const list = await attention();
    fireEvent.click(within(list).getByRole("button", { name: /^打开「登录页在 Safari 上白屏/ }));
    expect(await screen.findByRole("region", { name: "对话" })).toBeTruthy();
    await waitFor(() => expect(viewChat).toHaveBeenCalledWith("claude-code", "s1"));
    fireEvent.click(within(rail()).getByRole("button", { name: "首页" }));
    const back = await attention();
    expect(within(back).queryByText(/登录页在 Safari 上白屏/)).toBeNull();
    // Marked once, not again each time the lists are read anew.
    expect(viewChat).toHaveBeenCalledTimes(1);
  });

  it("leaves a completed turn unviewed until its transcript can be displayed", async () => {
    const scenario = data();
    const api = puttingAside(scenario);
    const readProjects = api.listProjects;
    const projects = vi
      .spyOn(api, "listProjects")
      .mockRejectedValue({ kind: "failed", message: "projects locked" });
    const view = vi.spyOn(api, "viewChat");
    show(scenario, api);

    fireEvent.click(within(await attention()).getByRole("button", { name: /^打开「登录页在 Safari 上白屏/ }));
    await screen.findByText("读不到对话");
    expectTechnicalDetails("projects locked");
    expect(screen.queryByRole("region", { name: "对话" })).toBeNull();
    expect(view).not.toHaveBeenCalled();

    projects.mockImplementation(readProjects);
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    await screen.findByRole("group", { name: "对话记录" });
    await waitFor(() => expect(view).toHaveBeenCalledWith("claude-code", "s1"));
  });

  it("says why it cannot be read and reads it again on a retry", async () => {
    const scenario = data();
    const api = createFakeApi(scenario);
    const read = api.attentionList;
    vi.spyOn(api, "attentionList").mockRejectedValue({ kind: "failed", message: "database is locked" });
    show(scenario, api);
    const problem = await screen.findByRole("alert");
    expect(problem.textContent).toContain("读不到要处理的对话。请重试。");
    vi.mocked(api.attentionList).mockImplementation(read);
    fireEvent.click(within(problem).getByRole("button", { name: "重试" }));
    expect(await attention()).toBeTruthy();
  });

  it("leaves a read that failed with the sync to the sync's recovery on the page", async () => {
    const detail = "no such table: idx.prompt_choice_alias";
    const sync = failedSync(detail);
    const blocked = { kind: "store", reason: sync.reason.reason, retryable: true };
    const scenario = { ...data(), sync };
    const api = createFakeApi(scenario);
    vi.spyOn(api, "listProjects").mockRejectedValue(blocked);
    vi.spyOn(api, "attentionList").mockRejectedValue(blocked);
    show(scenario, api);
    expect(await screen.findByText("暂时无法同步会话")).toBeTruthy();
    expect(screen.queryByText(/读不到要处理的对话/)).toBeNull();
  });

  it("leaves a read of a damaged archive to the restore the page offers", async () => {
    const sync = {
      ...failedSync("database disk image is malformed", false),
      recovery: { restore_at: 1, dropped: [] },
    };
    const damaged = { kind: "store", reason: sync.reason.reason, retryable: false };
    const scenario = { ...data(), sync };
    const api = createFakeApi(scenario);
    vi.spyOn(api, "listProjects").mockRejectedValue(damaged);
    vi.spyOn(api, "attentionList").mockRejectedValue({
      kind: "store",
      reason: { code: "corrupt", detail: "unknown quarantine reason" },
      retryable: false,
    });
    show(scenario, api);
    expect(await screen.findByText("Catch 的数据文件损坏了")).toBeTruthy();
    expect(screen.queryByText(/读不到要处理的对话/)).toBeNull();
    expect(screen.queryByRole("button", { name: "重试" })).toBeNull();
  });

  it("still says why it cannot be read when nothing else on the page explains the failed sync", async () => {
    const sync = failedSync("no such table: idx.prompt_choice_alias");
    const scenario = { ...data(), sync };
    const api = createFakeApi(scenario);
    vi.spyOn(api, "attentionList").mockRejectedValue({
      kind: "store",
      reason: sync.reason.reason,
      retryable: true,
    });
    show(scenario, api);
    const problem = await screen.findByRole("alert");
    expect(problem.textContent).toContain("读不到要处理的对话");
    expect(within(problem).getByRole("button", { name: "重试" })).toBeTruthy();
  });
});
