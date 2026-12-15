import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import type { ChatEntry, ChatHistory } from "../src/api";
import { readyRuntime, searchResults, testData } from "./fixture";
import { renderApp } from "./renderApp";
import { createFakeApi } from "./support/fakeApi";

vi.mock(
  "../src/features/projects/conversation/useTranscriptVirtualizer",
  () => import("./support/virtualizer"),
);
afterEach(cleanup);

const session = testData.sessions[0]!;
const text = "检查 475 的回归结果";
const entry = (id: string): ChatEntry => ({
  id,
  kind: "user",
  text,
  title: "",
  at: 100,
  paths: [],
  status: "",
  detail_bytes: 0,
  unavailable_bytes: 0,
});

it("opens the selected global prompt result at its exact record", async () => {
  const data = {
    ...testData,
    histories: [history],
    search: searchResults({
      prompts: [{ session, snippet: text, highlights: [], at: 100, source: { record_id: "1/3", text } }],
    }),
  };
  renderApp(data);
  fireEvent.click(screen.getByRole("button", { name: "搜索" }));
  fireEvent.change(await screen.findByRole("searchbox", { name: "搜索内容" }), { target: { value: "475" } });
  fireEvent.click(await screen.findByRole("button", { name: new RegExp(text) }));
  const pane = await screen.findByRole("region", { name: "对话" });
  await waitFor(() => expect(pane.querySelector("[data-prompt-target]")?.textContent).toContain(text));
  expect(pane.querySelector("[data-prompt-target]")?.getAttribute("data-index")).toBe("1");
});
const history: ChatHistory = {
  agent: session.agent,
  session_id: session.session_id,
  cwd: session.cwd,
  source_available: true,
  entries: [entry("1/2/0"), entry("1/3/0")],
  notice: null,
};

async function openReplayedPrompt(sameText: boolean) {
  const replay = { ...entry("1/9/0"), source_aliases: ["1/3/0"], text: sameText ? text : "更新后的输入" };
  renderApp({
    ...testData,
    histories: [{ ...history, entries: [entry("1/2/0"), replay] }],
    search: searchResults({
      prompts: [{ session, snippet: text, highlights: [], at: 100, source: { record_id: "1/3", text } }],
    }),
  });
  fireEvent.click(screen.getByRole("button", { name: "搜索" }));
  fireEvent.change(await screen.findByRole("searchbox", { name: "搜索内容" }), { target: { value: "475" } });
  fireEvent.click(await screen.findByRole("button", { name: new RegExp(text) }));
  return screen.findByRole("region", { name: "对话" });
}

it("locates the merged replay through the original record alias", async () => {
  const pane = await openReplayedPrompt(true);
  await waitFor(() =>
    expect(pane.querySelector("[data-prompt-target]")?.getAttribute("data-index")).toBe("1"),
  );
  expect(screen.queryByText("原提示词已无法定位，可以继续查看这段对话。")).toBeNull();
});

it("rejects a replay alias when the indexed prompt text changed", async () => {
  const pane = await openReplayedPrompt(false);
  expect(await screen.findByText("原提示词已无法定位，可以继续查看这段对话。")).toBeTruthy();
  expect(pane.querySelector("[data-prompt-target]")).toBeNull();
});

it("previews the exact project hit without loading the transcript or changing the row name", async () => {
  const preview = { snippet: text, highlights: [[3, 6] as [number, number]], at: null };
  const data = {
    ...testData,
    searchConversations: [{ session, matches: 2, source: { record_id: "1/3", text }, preview }],
  };
  const api = createFakeApi(data);
  renderApp(data, "zh", api);
  fireEvent.change(await screen.findByRole("searchbox", { name: "搜索对话" }), { target: { value: "475" } });
  const row = await screen.findByRole("button", { name: /2 处/ });
  vi.spyOn(row.closest(".tree-rows")!, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 500, 350));
  vi.spyOn(row, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 50, 300, 28));
  fireEvent.mouseEnter(row);
  const tip = await screen.findByRole("tooltip");
  expect(tip.querySelector("mark")?.textContent).toBe("475");
  expect(tip.textContent).not.toContain("时间未知");
  expect(row.getAttribute("aria-describedby")).toBe(tip.id);
  expect(api.callsOf("chatHistory")).toHaveLength(0);
  fireEvent.mouseLeave(row);
  expect(screen.queryByRole("tooltip")).toBeNull();
});

async function openProjectHit(child: boolean, live = false, parentLimit = false) {
  const source = {
    record_id: child ? "2/3" : "1/3",
    text,
    branch: child ? { id: "worker", record_prefix: "2/", label: "worker" } : undefined,
  };
  const data = {
    ...testData,
    searchConversations: [{ session, matches: 2, source }],
    histories: [{ ...history, branches: [{ id: "worker", record_prefix: "2/", label: "worker" }] }],
    branchHistories: [{ ...history, branchId: "worker", entries: [entry("2/3/0")] }],
    runtimes: live ? [readyRuntime(session.session_id)] : [],
  };
  const api = createFakeApi(data);
  if (parentLimit) {
    const read = api.chatHistory;
    vi.spyOn(api, "chatHistory").mockImplementation((...args) =>
      args[2] ? read(...args) : Promise.reject({ kind: "history", reason: { code: "read_limit" } }),
    );
  }
  renderApp(data, "zh", api);
  fireEvent.change(await screen.findByRole("searchbox", { name: "搜索对话" }), { target: { value: "475" } });
  fireEvent.click(await screen.findByRole("button", { name: /2 处/ }));
  const pane = await screen.findByRole("region", { name: "对话" });
  await waitFor(() => expect(pane.querySelector("[data-prompt-target]")?.textContent).toContain(text));
  expect(pane.querySelectorAll("[data-prompt-target]")).toHaveLength(1);
  return { pane, api };
}

it("locates the exact repeated input in the main conversation", async () => {
  const { pane } = await openProjectHit(false);
  expect(pane.querySelector("[data-prompt-target]")?.getAttribute("data-index")).toBe("1");
});

it("clears an earlier in-pane find when the same project result is opened again", async () => {
  await openProjectHit(false);
  fireEvent.click(screen.getByRole("button", { name: "在对话中查找" }));
  fireEvent.change(screen.getByRole("searchbox", { name: "在对话中查找" }), { target: { value: "475" } });
  fireEvent.click(screen.getByRole("button", { name: /2 处/ }));
  await waitFor(() => expect(screen.queryByRole("searchbox", { name: "在对话中查找" })).toBeNull());
});

it("locates a child input and lets the reader return to the main conversation", async () => {
  const { pane, api } = await openProjectHit(true);
  expect(api.callsOf("chatHistory")).toContainEqual([session.agent, session.session_id, "worker"]);
  fireEvent.click(screen.getByRole("button", { name: "返回主会话" }));
  await waitFor(() => expect(pane.querySelector("[data-prompt-target]")).toBeNull());
  expect(screen.queryByText("原提示词已无法定位，可以继续查看这段对话。")).toBeNull();
});

it("keeps the live conversation reachable after returning from a located child", async () => {
  await openProjectHit(true, true);
  fireEvent.click(screen.getByRole("button", { name: "返回主会话" }));
  fireEvent.click(await screen.findByRole("button", { name: "查看实时对话" }));
  expect(await screen.findByRole("textbox", { name: "给 Agent 的消息" })).toBeTruthy();
});

it("reopens a search hit after the reader switched to live chat", async () => {
  const { pane } = await openProjectHit(true, true);
  fireEvent.click(screen.getByRole("button", { name: "查看实时对话" }));
  await screen.findByRole("textbox", { name: "给 Agent 的消息" });
  fireEvent.click(screen.getByRole("button", { name: /2 处/ }));
  await waitFor(() => expect(pane.querySelector("[data-prompt-target]")?.textContent).toContain(text));
  expect(screen.getByRole("button", { name: "返回主会话" })).toBeTruthy();
});

it("opens a verified child without reading an over-budget parent transcript", async () => {
  const { api } = await openProjectHit(true, false, true);
  expect(vi.mocked(api.chatHistory).mock.calls).toEqual([[session.agent, session.session_id, "worker"]]);
});

it("reveals a global title hit beyond the project's first page and stops paging there", async () => {
  const title = "PR 387 测试";
  const target = { ...session, source_title: title };
  const sessions = Array.from({ length: 230 }, (_, index) => ({
    ...session,
    session_id: String(index),
  }));
  sessions[110] = target;
  const data = {
    ...testData,
    sessions,
    histories: [history],
    search: searchResults({
      conversations: [{ session: target, snippet: title, highlights: [], at: target.updated_at }],
    }),
  };
  const api = createFakeApi(data);
  renderApp(data, "zh", api);
  fireEvent.click(screen.getByRole("button", { name: "搜索" }));
  fireEvent.change(await screen.findByRole("searchbox", { name: "搜索内容" }), { target: { value: "387" } });
  fireEvent.click(await screen.findByRole("button", { name: /PR 387/ }));
  const row = await screen.findByRole("button", { name: /^PR 387/ });
  expect(row.closest("li")?.getAttribute("aria-current")).toBe("true");
  expect(
    api
      .callsOf("listSessions")
      .filter((args) => args[0] === session.project_id && !args[2])
      .map((args) => args[3]),
  ).toEqual([50, 100, 200]);
});
