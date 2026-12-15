import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Api, ChatEntry, ChatHistory, ChatSnapshot } from "../src/api";
import { readConversationDetail } from "../src/features/projects/conversation/conversationReadModel";
import { testData } from "./fixture";
import { renderApp } from "./renderApp";
import { chatDetail } from "./support/chatDetail";
import { afterWrite } from "./support/engine-answers";
import { createFakeApi, type FakeApi, type FakeData } from "./support/fakeApi";
import { expectTechnicalDetails } from "./support/technicalDetails";

vi.mock(
  "../src/features/projects/conversation/useTranscriptVirtualizer",
  () => import("./support/virtualizer"),
);
afterEach(cleanup);
const first = testData.sessions[0]!;
const entry = (id: string, text: string, kind: ChatEntry["kind"] = "user"): ChatEntry => ({
  id,
  kind,
  text,
  title: "",
  status: "",
  detail_bytes: 0,
  unavailable_bytes: 0,
  paths: [],
  at: null,
});
const source = (entries: ChatEntry[]): ChatHistory => ({
  agent: first.agent,
  session_id: first.session_id,
  cwd: first.cwd,
  source_available: true,
  entries,
  notice: null,
});
const snapshot = (entries: ChatEntry[], changes: Partial<ChatSnapshot> = {}): ChatSnapshot => ({
  runtime_id: "readable",
  agent: first.agent,
  session_id: first.session_id,
  cwd: first.cwd!,
  phase: "ready",
  turn: 0,
  can_steer: false,
  streaming_entry_id: null,
  entries,
  requests: [],
  error: null,
  auth_required: false,
  stop_reason: null,
  ...changes,
});
/** The fake over `data`, whose 接着做 connects with the recorded entries, as catch-chat replays them. */
function resuming(data: FakeData, history: ChatHistory): FakeApi {
  return afterWrite(createFakeApi(data), "chatOpen", () => {
    data.runtimes = [snapshot(history.entries)];
  });
}
const open = async () => fireEvent.click(await screen.findByRole("button", { name: /^登录页在 Safari/ }));
const mode = (name: string) =>
  within(screen.getByRole("radiogroup", { name: "显示" })).getByRole("radio", { name });

describe("one readable conversation across source and runtime", () => {
  it("explains denied source access and keeps system wording behind details", async () => {
    const recorded = source([entry("retained", "归档里保留的问题")]);
    recorded.source_available = false;
    recorded.notice = {
      kind: "archive",
      reason: { code: "source_permission_denied", detail: "source read denied" },
    };
    const data: FakeData = { ...testData, histories: [recorded] };
    renderApp(data, "zh", createFakeApi(data));
    await open();
    expect(await screen.findByText(/读取原始记录的权限不足/)).toBeTruthy();
    expect(screen.getByText("归档里保留的问题")).toBeTruthy();
    expect(screen.queryByText(/原始记录已丢失/)).toBeNull();
    expectTechnicalDetails("source read denied");
  });

  it("names skipped oversized records without implying the original was lost", async () => {
    const skipped: ChatEntry = {
      ...entry("large", "", "notice"),
      notice: { kind: "record_too_large", bytes: 65 * 1024 * 1024 },
    };
    const data: FakeData = {
      ...testData,
      histories: [source([entry("before", "前面的消息"), skipped, entry("after", "后面的消息")])],
    };
    renderApp(data, "zh", createFakeApi(data));
    await open();
    const title = await screen.findByText("单条记录过大");
    fireEvent.click(title);
    expect(await screen.findByText(/原文仍在源文件中/)).toBeTruthy();
    expect(screen.queryByText(/原始内容已不可用/)).toBeNull();
    expect(screen.queryByText("状态", { exact: true })).toBeNull();
    expect(screen.getByText("前面的消息")).toBeTruthy();
    expect(screen.getByText("后面的消息")).toBeTruthy();
    expect(within(title.closest("details")!).queryByRole("button", { name: "复制（脱敏）" })).toBeNull();
  });

  it.each([null, "完整", "只看我说的"])(
    "keeps prompt navigation and baseline notices compatible with the %s reading choice",
    async (choice) => {
      const text = "原来的问题";
      const recorded = source([entry("prompt-record/0", text)]);
      recorded.notice = {
        kind: "archive",
        reason: { code: "source_unreadable", detail: "Recorded source note" },
      };
      const live = snapshot(recorded.entries, {
        history_notice: { kind: "replay", reason: { code: "read_limit" } },
      });
      const data: FakeData = {
        ...testData,
        histories: [recorded],
        runtimes: [live],
        myPrompts: {
          prompts: [
            {
              agent: first.agent,
              session_id: first.session_id,
              project_id: first.project_id,
              record_id: "prompt-record",
              text,
              at: 1,
              sentence: "original",
              common: false,
            },
          ],
          common: [],
        },
      };
      renderApp(data, "zh", createFakeApi(data));
      fireEvent.click(
        within(screen.getByRole("navigation", { name: "页面" })).getByRole("button", {
          name: "我的提示词",
        }),
      );
      fireEvent.click(await screen.findByRole("button", { name: /^打开来源对话/ }));
      await screen.findByText("无法读取原始记录。先显示 Catch 已存下的内容。");
      expectTechnicalDetails("Recorded source note");
      expect(screen.queryByRole("textbox", { name: "给 Agent 的消息" })).toBeNull();
      expect(document.querySelector("[data-prompt-target]")?.textContent).toContain(text);
      expect(mode("精简").getAttribute("aria-checked")).toBe("true");
      if (choice) fireEvent.click(mode(choice));
      fireEvent.click(screen.getByRole("button", { name: "查看实时对话" }));
      await screen.findByRole("textbox", { name: "给 Agent 的消息" });
      expect(mode(choice ?? "精简").getAttribute("aria-checked")).toBe("true");
      expect(screen.getByText(/历史记录容量超限/)).toBeTruthy();
      expect(screen.queryByText(/Recorded source note/)).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "返回我的提示词" }));
      expect(await screen.findByRole("heading", { name: "我的提示词" })).toBeTruthy();
    },
  );

  it("keeps compact as the default after connecting", async () => {
    const history = source([entry("recorded-question", "原来的问题")]);
    const data: FakeData = { ...testData, histories: [history] };
    const api = resuming(data, history);
    renderApp(data, "zh", api);
    await open();
    expect(mode("精简").getAttribute("aria-checked")).toBe("true");
    fireEvent.click(await screen.findByRole("button", { name: "接着做" }));
    await screen.findByRole("textbox", { name: "给 Agent 的消息" });
    expect(mode("精简").getAttribute("aria-checked")).toBe("true");
    await screen.findByText("原来的问题");
    expect(screen.getAllByText("原来的问题")).toHaveLength(1);
    expect(api.callsOf("chatOpen")).toEqual([[first.agent, first.session_id]]);
  });

  it.each(["只看我说的", "完整"])(
    "retains the explicit %s reading choice when connecting",
    async (choice) => {
      const history = source([entry("u", "原来的问题")]);
      const data: FakeData = { ...testData, histories: [history] };
      renderApp(data, "zh", resuming(data, history));
      await open();
      fireEvent.click(mode(choice));
      fireEvent.click(await screen.findByRole("button", { name: "接着做" }));
      await screen.findByRole("textbox", { name: "给 Agent 的消息" });
      expect(mode(choice).getAttribute("aria-checked")).toBe("true");
    },
  );

  it("reads frozen source details through the history API while connected", async () => {
    const api = {
      chatDetail: vi.fn<Api["chatDetail"]>(async () => chatDetail("live output")),
      chatHistoryDetail: vi.fn<Api["chatHistoryDetail"]>(async () => chatDetail("source output")),
    };
    const scope = { agent: first.agent, sessionId: first.session_id, runtimeId: "readable" };
    expect(await readConversationDetail(api, scope, "source/record/tool-1")).toEqual(
      chatDetail("source output"),
    );
    expect(api.chatDetail).not.toHaveBeenCalled();
    expect(api.chatHistoryDetail).toHaveBeenCalledWith(first.agent, first.session_id, "source/record/tool-1");
  });

  it("keeps new runtime detail and branch history in their own scopes", async () => {
    const api = {
      chatDetail: vi.fn<Api["chatDetail"]>(async () => chatDetail("live output")),
      chatHistoryDetail: vi.fn<Api["chatHistoryDetail"]>(async () => chatDetail("branch output")),
    };
    expect(
      await readConversationDetail(
        api,
        { agent: first.agent, sessionId: first.session_id, runtimeId: "readable" },
        "tool-new",
      ),
    ).toEqual(chatDetail("live output"));
    expect(
      await readConversationDetail(
        api,
        { agent: first.agent, sessionId: first.session_id, branchId: "child" },
        "source/child",
      ),
    ).toEqual(chatDetail("branch output"));
    expect(api.chatHistoryDetail).toHaveBeenCalledWith(
      first.agent,
      first.session_id,
      "source/child",
      "child",
    );
  });

  it("routes connected source output copy and turn diffs through the same frozen history locator", async () => {
    const tool: ChatEntry = {
      ...entry("source/record/edit", "recorded tail", "tool"),
      title: "Edit file",
      status: "completed",
      detail_bytes: 200,
      has_file_diff: true,
      tool: { kind: "edit", target: "src/app.ts" },
    };
    const current = snapshot([entry("question", "修复问题"), tool]);
    const data: FakeData = { ...testData, runtimes: [current] };
    const api = createFakeApi(data);
    const output = JSON.stringify([
      { type: "diff", path: "src/app.ts", oldText: "before", newText: "after" },
    ]);
    const historyDetail = vi.fn<Api["chatHistoryDetail"]>(async () => chatDetail(output));
    const runtimeDetail = vi.fn<Api["chatDetail"]>(async () => chatDetail("wrong runtime"));
    const copy = vi.fn<Api["chatCopy"]>(api.chatCopy);
    renderApp(data, "zh", {
      ...api,
      chatHistoryDetail: historyDetail,
      chatDetail: runtimeDetail,
      chatCopy: copy,
    });
    await open();
    fireEvent.click(await screen.findByText("工作过程"));
    const group = document.querySelector("details.tool-run")!;
    const summary = await within(group as HTMLElement).findByText("修改文件 · app.ts");
    fireEvent.click(summary);
    const details = summary.closest("details")!;
    fireEvent.click(within(details).getByRole("button", { name: "复制（脱敏）" }));
    await waitFor(() => expect(copy).toHaveBeenCalledWith(output));
    fireEvent.click(screen.getByText("查看本轮变更"));
    expect(await screen.findByText("after")).toBeTruthy();
    expect(historyDetail).toHaveBeenCalledTimes(2);
    expect(historyDetail).toHaveBeenLastCalledWith(first.agent, first.session_id, tool.id);
    expect(runtimeDetail).not.toHaveBeenCalled();
  });

  it("does not merge imported source updates into a runtime baseline, across navigation and reconnect", async () => {
    const original = entry("recorded-question", "重复的问题");
    const history = source([original]);
    let current: ChatSnapshot | undefined = snapshot([original]);
    const data: FakeData = { ...testData, histories: [history] };
    let cursor = 0;
    const changed = () => api.announceChat();
    const api: FakeApi = createFakeApi(data, {
      chatList: async () => (current ? [{ ...structuredClone(current), entries: [] }] : []),
      chatChanges: async () => ({
        cursor: ++cursor,
        reset: true,
        snapshot: structuredClone(current!),
        changes: [],
      }),
      chatClose: async () => {
        current = undefined;
        changed();
      },
      chatOpen: async () => {
        current = snapshot(structuredClone(history.entries), { runtime_id: "reconnected" });
        changed();
        return structuredClone(current);
      },
    });
    renderApp(data, "zh", api);
    await open();
    await screen.findByText("重复的问题");
    current!.entries.push(entry("live-question", "重复的问题"));
    current!.phase = "running";
    current!.turn = 1;
    changed();
    await waitFor(() => expect(screen.getAllByText("重复的问题")).toHaveLength(2));
    // The importer observes the same live message with its own source identity.
    history.entries.push(entry("recorded-later", "重复的问题"));
    api.announce({ data: true });
    fireEvent.click(
      within(screen.getByRole("navigation", { name: "页面" })).getByRole("button", {
        name: "首页",
      }),
    );
    fireEvent.click(
      within(screen.getByRole("navigation", { name: "页面" })).getByRole("button", {
        name: "全部项目",
      }),
    );
    await open();
    await waitFor(() => expect(screen.getAllByText("重复的问题")).toHaveLength(2));
    fireEvent.click(screen.getByRole("button", { name: "换个 Agent 接着做或复制上下文" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "关闭连接" }));
    const resume = await screen.findByRole("button", { name: "接着做" });
    await waitFor(() => expect(resume.hasAttribute("disabled")).toBe(false));
    fireEvent.click(resume);
    await screen.findByRole("textbox", { name: "给 Agent 的消息" });
    await waitFor(() => expect(screen.getAllByText("重复的问题")).toHaveLength(2));
  });

  it("shows baseline warnings and pending permissions in the compact connected view", async () => {
    const current: ChatSnapshot = {
      ...snapshot([entry("recorded", "原来的问题")], {
        phase: "running",
        requests: [
          {
            id: "approval",
            kind: "permission",
            title: "Read file",
            schema: null,
            choices: [{ id: "once", name: "允许一次", kind: "allow_once" }],
          },
        ],
      }),
      history_notice: { kind: "archive", reason: { code: "source_missing" } },
    };
    const data: FakeData = { ...testData, runtimes: [current] };
    const api = createFakeApi(data);
    const respond = vi.fn<Api["chatRespond"]>(api.chatRespond);
    renderApp(data, "zh", { ...api, chatRespond: respond });
    await open();
    await screen.findByText(/先显示 Catch 已存下的内容/);
    expect(mode("精简").getAttribute("aria-checked")).toBe("true");
    expect(await screen.findByRole("button", { name: "允许一次" })).toBeTruthy();
    fireEvent.click(mode("只看我说的"));
    expect(screen.getByRole("button", { name: "允许一次" })).toBeTruthy();
    expect(respond).not.toHaveBeenCalled();
  });
});

vi.mock("../src/features/projects/conversation/PierreDiff", () => import("./support/plainDiff"));
