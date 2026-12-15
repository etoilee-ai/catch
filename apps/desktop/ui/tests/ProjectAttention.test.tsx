import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { endedTurn, failedSync, liveTurn, syncWrote, testData } from "./fixture";
import { rail, renderApp } from "./renderApp";
import { afterWrite } from "./support/engine-answers";
import { createFakeApi, type FakeData } from "./support/fakeApi";

afterEach(cleanup);

/** 要处理 as the engine lists it: the agent asking, then the failed turn, then the finished one. */
function data(): FakeData {
  const asking = liveTurn("s3", 20, { kind: "permission", title: "运行 npm test" });
  return {
    ...testData,
    runtimes: [asking.runtime],
    attention: [
      asking.row,
      endedTurn("s2", { kind: "failed", reason: { code: "max_tokens" } }, 10),
      endedTurn("s1", { kind: "finished" }, 3),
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
  const api = afterWrite(createFakeApi(scenario), "ignoreChat", aside);
  return afterWrite(api, "viewChat", aside);
}

/** Renders every project on the fake over `scenario`. */
function show(scenario: FakeData, api = puttingAside(scenario)) {
  renderApp(scenario, "zh", api);
  return api;
}

function pending() {
  return screen.findByRole("region", { name: /^要处理（/ });
}

describe("要处理 above the project list", () => {
  it("explains a failed read and lets the user retry from the projects page", async () => {
    const scenario = data();
    const api = createFakeApi(scenario);
    const readAttention = api.attentionList;
    const reads = vi
      .spyOn(api, "attentionList")
      .mockRejectedValue({ kind: "failed", message: "database is locked" });
    show(scenario, api);

    const notice = await screen.findByRole("region", { name: "要处理" });
    expect(within(notice).getByRole("alert").textContent).toContain("读不到要处理的对话。请重试。");
    reads.mockImplementation(readAttention);
    fireEvent.click(within(notice).getByRole("button", { name: "重试" }));

    const list = await pending();
    expect(within(list).getAllByRole("listitem")).toHaveLength(3);
    expect(within(list).queryByRole("alert")).toBeNull();
  });

  it("reports a read that failed with the sync, since this page shows no sync recovery", async () => {
    const sync = failedSync("no such table: idx.prompt_choice_alias");
    const scenario = { ...data(), sync };
    const api = createFakeApi(scenario);
    vi.spyOn(api, "attentionList").mockRejectedValue({
      kind: "store",
      reason: sync.reason.reason,
      retryable: true,
    });
    show(scenario, api);

    const notice = await screen.findByRole("region", { name: "要处理" });
    expect(within(notice).getByRole("alert").textContent).toContain("读不到要处理的对话");
    expect(screen.queryByText("暂时无法同步会话")).toBeNull();
  });

  it("does not show a read failure while the first sync is still running", async () => {
    const scenario = data();
    const api = createFakeApi(scenario);
    const reads = vi.spyOn(api, "attentionList").mockRejectedValue({ kind: "no_data_yet" });
    show(scenario, api);

    await waitFor(() => expect(reads).toHaveBeenCalled());
    expect(screen.queryByRole("region", { name: /^要处理/ })).toBeNull();
  });

  it("lists what the home page lists, with the same states and reasons", async () => {
    show(data());
    const list = await pending();
    expect(within(list).getByRole("heading").textContent).toBe("要处理（3）");
    const cards = within(list).getAllByRole("listitem");
    expect(cards.map((card) => within(card).getAllByRole("button")[0]!.getAttribute("aria-label"))).toEqual([
      "等你批准 · 把发票导出改成按月分组",
      "失败了 · 给购物车加上数量上限",
      "完成了 · 登录页在 Safari 上白屏，帮我查一下原因。",
    ]);
    expect(cards[0]?.textContent).toContain("Claude Code · 请求权限：运行 npm test");
    expect(cards[1]?.textContent).toContain("Codex · 出错：Agent 达到 token 上限，停止了这一轮。");
    expect(within(cards[0]!).queryByRole("button", { name: /^忽略/ })).toBeNull();
  });

  it("puts a conversation aside on both pages at once", async () => {
    const api = show(data());
    const list = await pending();
    fireEvent.click(within(list).getByRole("button", { name: "忽略「给购物车加上数量上限」" }));
    await waitFor(() => expect(within(list).getAllByRole("listitem")).toHaveLength(2));
    fireEvent.click(within(rail()).getByRole("button", { name: "首页" }));
    const home = await screen.findByRole("list", { name: /^要处理/ });
    expect(within(home).queryByText(/给购物车加上数量上限/)).toBeNull();
    expect(api.callsOf("ignoreChat")).toEqual([["codex", "s2"]]);
  });

  it("clears an ignore failure when a newer turn appears in the same conversation", async () => {
    const scenario = data();
    const api = createFakeApi(scenario);
    vi.spyOn(api, "ignoreChat").mockRejectedValue({ kind: "failed", message: "database is locked" });
    show(scenario, api);
    const list = await pending();
    fireEvent.click(within(list).getByRole("button", { name: "忽略「给购物车加上数量上限」" }));
    expect((await within(list).findByRole("alert")).textContent).toContain("给购物车加上数量上限");

    // The newer turn ended, and the engine lists how.
    scenario.attention = scenario.attention?.map((entry) =>
      entry.session_id === "s2" ? endedTurn("s2", { kind: "finished" }, 1) : entry,
    );
    act(() => api.announce(syncWrote));
    await within(list).findByRole("button", { name: "完成了 · 给购物车加上数量上限" });
    expect(within(list).queryByRole("alert")).toBeNull();
  });

  it("shows a recorded interruption in the UI language", async () => {
    show({
      ...testData,
      attention: [
        endedTurn(
          "s2",
          { kind: "interrupted", reason: { kind: "chat_issue", reason: { code: "connection_closed" } } },
          5,
        ),
      ],
    });
    const list = await pending();
    expect(within(list).getByText(/Agent 连接已关闭/)).toBeTruthy();
  });

  it("opens a finished conversation beside the list, which then leaves 要处理", async () => {
    const api = show(data());
    const list = await pending();
    fireEvent.click(within(list).getByRole("button", { name: /^完成了 · 登录页在 Safari/ }));
    expect(await screen.findByRole("region", { name: "对话" })).toBeTruthy();
    await waitFor(() => expect(within(list).getAllByRole("listitem")).toHaveLength(2));
    expect(api.callsOf("viewChat")).toEqual([["claude-code", "s1"]]);
  });
});
