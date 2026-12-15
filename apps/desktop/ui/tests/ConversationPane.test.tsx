import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChatSnapshot } from "../src/api";
import { handingOff, liveTurn, testData } from "./fixture";
import { renderApp } from "./renderApp";
import { afterWrite, nextSnapshot } from "./support/engine-answers";
import { createFakeApi, type FakeApi, type FakeData } from "./support/fakeApi";
import { expectTechnicalDetails } from "./support/technicalDetails";

// jsdom has no viewport measurements; every transcript row is drawn, as a tall enough pane would.
vi.mock(
  "../src/features/projects/conversation/useTranscriptVirtualizer",
  () => import("./support/virtualizer"),
);

afterEach(cleanup);
const first = testData.sessions[0]!;
const view = (changes: Partial<ChatSnapshot> = {}): ChatSnapshot => ({
  ...liveTurn(first.session_id, 0).runtime,
  runtime_id: "r1",
  ...changes,
});
const open = async () => fireEvent.click(await screen.findByRole("button", { name: /^登录页在 Safari/ }));
/** The ▾ beside 接着做, opened: the other ways to go on with the conversation. */
const more = async () => {
  fireEvent.click(await screen.findByRole("button", { name: "换个 Agent 接着做或复制上下文" }));
  return screen.getByRole("menu");
};

/** Hands the open conversation to another agent as it is: edit nothing, preview, send. */
async function handOff() {
  fireEvent.click(within(await more()).getByRole("menuitem", { name: "换个 Agent 接着做" }));
  const edit = await screen.findByLabelText("编辑上下文");
  await waitFor(() => expect((edit as HTMLTextAreaElement).disabled).toBe(false));
  fireEvent.click(screen.getByRole("button", { name: "脱敏并预览" }));
  fireEvent.click(await screen.findByRole("button", { name: "发送并开始" }));
}

/** `api` whose `chatClose` ends the connection: the shell lists none after it. */
function closing(data: FakeData, api: FakeApi): FakeApi {
  return afterWrite(api, "chatClose", (id) => {
    data.runtimes = (data.runtimes ?? []).filter((each) => each.runtime_id !== id);
  });
}

/**
 * The app on data whose next hand-off fails before the new agent had a conversation, the way a
 * hand-off fails in the shell: the pane follows the failed connection, which has no session id.
 */
async function failedHandoff() {
  const failed = view({
    session_id: null,
    phase: "failed",
    error: { kind: "diagnostic", message: "Connection closed before session/new" },
  });
  const data: FakeData = { ...testData, ...handingOff, runtimes: [failed], handoffStart: failed };
  const api = closing(data, createFakeApi(data));
  renderApp(data, "zh", api);
  await open();
  await handOff();
  await screen.findByRole("button", { name: "详情" });
  expectTechnicalDetails("Connection closed before session/new");
  return api;
}

describe("a conversation in the projects page's pane", () => {
  it("closes a failed hand-off without a session id from the pane that shows it", async () => {
    const api = await failedHandoff();
    expect(
      within(await more())
        .getByRole("menuitem", { name: "复制上下文" })
        .hasAttribute("disabled"),
    ).toBe(true);
    fireEvent.click(screen.getAllByRole("button", { name: "关闭连接" })[0]!);
    await waitFor(() => expect(api.callsOf("chatClose")).toEqual([["r1"]]));
    // It never had a conversation, so the pane says so instead of reading one forever.
    expect(await screen.findByText("这个连接已关闭，它没来得及开始对话，没有可显示的内容。")).toBeTruthy();
  });

  it("shows what a closed hand-off's conversation wrote down, and can continue it", async () => {
    const second = testData.sessions[1]!;
    const started = view({ agent: second.agent, session_id: second.session_id, phase: "ready" });
    const data: FakeData = { ...testData, ...handingOff, runtimes: [started], handoffStart: started };
    const api = closing(data, createFakeApi(data));
    renderApp(data, "zh", api);
    await open();
    await handOff();
    expect(await screen.findByRole("textbox", { name: "给 Agent 的消息" })).toBeTruthy();

    fireEvent.click(within(await more()).getByRole("menuitem", { name: "关闭连接" }));
    const resume = await screen.findByRole("button", { name: "接着做" });
    await waitFor(() => expect(resume.hasAttribute("disabled")).toBe(false));
    expect(screen.queryByLabelText("正在读取对话")).toBeNull();
    expect(api.callsOf("chatClose")).toEqual([[started.runtime_id]]);
  });

  it("shows the transcript's shape and says it is reading until a long history arrives", async () => {
    const api = createFakeApi(testData);
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    renderApp(testData, "zh", {
      ...api,
      chatHistory: async (...args) => {
        await held;
        return api.chatHistory(...args);
      },
    });
    await open();
    const reading = await screen.findByRole("status", { name: "正在读取对话" });
    expect(within(reading).getByText("正在读取对话")).toBeTruthy();
    release();
    expect(await screen.findByRole("group", { name: "对话记录" })).toBeTruthy();
    expect(screen.queryByRole("status", { name: "正在读取对话" })).toBeNull();
  });

  it("reads the agents and the context of a hand-off without calling the agent unavailable", async () => {
    const data: FakeData = { ...testData, ...handingOff };
    const api = createFakeApi(data);
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    renderApp(data, "zh", {
      ...api,
      chatCapabilities: async () => {
        await held;
        return api.chatCapabilities();
      },
      sessionContext: async (...args) => {
        await held;
        return api.sessionContext(...args);
      },
    });
    await open();
    fireEvent.click(within(await more()).getByRole("menuitem", { name: "换个 Agent 接着做" }));
    expect(await screen.findByRole("status", { name: "正在读取可用的 Agent" })).toBeTruthy();
    expect(screen.getByRole("status", { name: "正在读取上下文" })).toBeTruthy();
    expect(screen.queryByText("目标 Agent 不可用")).toBeNull();
    release();
    const edit = await screen.findByLabelText("编辑上下文");
    await waitFor(() => expect((edit as HTMLTextAreaElement).disabled).toBe(false));
    expect(screen.queryByRole("status", { name: "正在读取可用的 Agent" })).toBeNull();
  });

  it("closes a failed hand-off when its pane closes, since nothing else leads to it", async () => {
    const api = await failedHandoff();
    fireEvent.click(screen.getByRole("button", { name: "关闭，回到时间轴" }));
    await waitFor(() => expect(api.callsOf("chatClose")).toEqual([["r1"]]));
  });

  it("shows the conversation a hand-off reported after it started, once its connection closes", async () => {
    const second = testData.sessions[1]!;
    // As the shell starts one: connecting, before its agent made a conversation.
    let current = view({ agent: second.agent, session_id: null, phase: "connecting" });
    const relays = [
      {
        agent: second.agent,
        session_id: second.session_id,
        source_agent: first.agent,
        source_session_id: first.session_id,
      },
    ];
    const data: FakeData = { ...testData, ...handingOff, runtimes: [current], relays };
    const changed = () => api.announceChat();
    let cursor = 0;
    const api = createFakeApi(data, {
      chatStartHandoff: async () => structuredClone(current),
      chatList: async () => (current.phase === "closed" ? [] : [structuredClone(current)]),
      chatChanges: async () => ({
        cursor: ++cursor,
        reset: true,
        snapshot: structuredClone(current),
        changes: [],
      }),
      chatClose: async () => {
        current = { ...current, phase: "closed" };
        changed();
      },
    });
    renderApp(data, "zh", api);
    await open();
    await handOff();
    expect(await screen.findByText("正在连接 Agent…")).toBeTruthy();

    current = { ...current, session_id: second.session_id, phase: "ready" };
    changed();
    expect(await screen.findByText("已连接")).toBeTruthy();
    // Once the agent made the conversation, the pane says where it came from.
    expect(await screen.findByRole("button", { name: "接力自 Claude Code" })).toBeTruthy();
    fireEvent.click(within(await more()).getByRole("menuitem", { name: "关闭连接" }));
    const resume = await screen.findByRole("button", { name: "接着做" });
    await waitFor(() => expect(resume.hasAttribute("disabled")).toBe(false));
    expect(screen.queryByText("这个连接已关闭，它没来得及开始对话，没有可显示的内容。")).toBeNull();
  });

  it("waits for a list of connections read after a hand-off started before calling it closed", async () => {
    const started = view({ session_id: null, phase: "connecting" });
    const data: FakeData = { ...testData, ...handingOff, runtimes: [started] };
    const api = createFakeApi(data);
    // The connections the shell lists, and a read of them that is still on its way.
    let listed: (typeof started)[] = [];
    let release = () => {};
    let held: Promise<void> | null = null;
    renderApp(data, "zh", {
      ...api,
      chatStartHandoff: async () => {
        held = new Promise((resolve) => (release = resolve));
        return structuredClone(started);
      },
      chatList: async () => {
        await held;
        return structuredClone(listed);
      },
    });
    await open();
    await handOff();

    // The pane follows the new connection while the list it has was read before it started.
    expect(await screen.findByLabelText("正在读取对话")).toBeTruthy();
    expect(screen.queryByText("这个连接已关闭，它没来得及开始对话，没有可显示的内容。")).toBeNull();
    listed = [started];
    release();
    expect(await screen.findByText("正在连接 Agent…")).toBeTruthy();
  });

  it("shows a hand-off as its conversation once it has one: the row, the time and the artifacts", async () => {
    const second = testData.sessions[1]!;
    const said = { id: "u1", kind: "user", text: "继续", title: "", status: "", detail_bytes: 0 } as const;
    let current = view({
      agent: second.agent,
      session_id: null,
      phase: "connecting",
      entries: [{ ...said, unavailable_bytes: 0, paths: [], at: null }],
    });
    const data: FakeData = { ...testData, ...handingOff, runtimes: [current] };
    let cursor = 0;
    const api = createFakeApi(data, {
      chatStartHandoff: async () => structuredClone(current),
      chatList: async () => [structuredClone(current)],
      chatChanges: async () => ({
        cursor: ++cursor,
        reset: true,
        snapshot: structuredClone(current),
        changes: [],
      }),
    });
    renderApp(data, "zh", api);
    await open();
    await handOff();
    expect(await screen.findByText("正在连接 Agent…")).toBeTruthy();

    // The agent made the conversation, which the list already has.
    current = { ...current, session_id: second.session_id, phase: "ready" };
    api.announceChat();
    const row = screen.getByRole("button", { name: /^给购物车加上数量上限/ }).closest("li")!;
    await waitFor(() => expect(row.getAttribute("aria-current")).toBe("true"));
    const clock = await screen.findByRole("img", { name: "会话时间和消息数" });
    fireEvent.mouseEnter(clock);
    expect(screen.getByRole("tooltip").textContent).toContain("你发送了 3 条消息");
    expect(screen.getAllByTitle("在这里预览").length).toBeGreaterThan(0);
    // The pane kept its connection all along.
    expect(screen.getByRole("textbox", { name: "给 Agent 的消息" })).toBeTruthy();
  });

  it("closes a hand-off left while connecting once it fails, and keeps it while it connects", async () => {
    const connecting = view({ session_id: null, phase: "connecting" });
    const data: FakeData = { ...testData, ...handingOff, runtimes: [connecting] };
    // The shell's list of connections, which the test moves on.
    let runtimes = [structuredClone(connecting)];
    const close = vi.fn<(id: string) => Promise<void>>(async (id) => {
      runtimes = runtimes.filter((each) => each.runtime_id !== id);
    });
    const api = createFakeApi(data, {
      chatStartHandoff: async () => structuredClone(connecting),
      chatList: async () => structuredClone(runtimes),
      chatClose: close,
    });
    renderApp(data, "zh", api);
    await open();
    await handOff();
    expect(await screen.findByText("正在连接 Agent…")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "关闭，回到时间轴" }));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(close).not.toHaveBeenCalled();
    runtimes = [
      { ...runtimes[0]!, phase: "failed", error: { kind: "diagnostic", message: "initialize timed out" } },
    ];
    api.announceChat();
    await waitFor(() => expect(close).toHaveBeenCalledWith("r1"));
  });

  it("offers a new conversation from archived history without resuming or sending automatically", async () => {
    const data: FakeData = {
      ...testData,
      ...handingOff,
      histories: [
        {
          agent: first.agent,
          session_id: first.session_id,
          cwd: first.cwd,
          source_available: false,
          entries: [],
          notice: null,
        },
      ],
    };
    const api = createFakeApi(data);
    const openOriginal = vi.fn<typeof api.chatOpen>(api.chatOpen);
    const start = vi.fn<typeof api.chatStartHandoff>(api.chatStartHandoff);
    renderApp(data, "zh", { ...api, chatOpen: openOriginal, chatStartHandoff: start });
    await open();
    expect(await screen.findByText("仅保留归档")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "接着做" }));
    expect(await screen.findByRole("heading", { name: "打不开原来的对话" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "用这段上下文新开对话" }));
    const editor = await screen.findByRole("textbox", { name: "编辑上下文" });
    await waitFor(() => expect(editor).toHaveProperty("disabled", false));
    fireEvent.click(screen.getByRole("button", { name: "脱敏并预览" }));
    expect(await screen.findByRole("heading", { name: "确认最终发送内容" })).toBeTruthy();
    expect(openOriginal).not.toHaveBeenCalled();
    expect(start).not.toHaveBeenCalled();
  });
  it("browses archived facts without starting an agent and reports launch failures", async () => {
    // The shell cannot start the agents' adapter: no agent offers chat, and chat calls fail.
    const capabilities = testData.agents.map(({ id }) => ({
      agent: id,
      available: false,
      reason: "adapter missing",
      setup_issue: null,
      shutdown: null,
    }));
    const data: FakeData = { ...testData, chatFailure: "adapter missing", capabilities };
    const api = createFakeApi(data);
    const start = vi.fn<typeof api.chatOpen>(api.chatOpen);
    renderApp(data, "zh", { ...api, chatOpen: start });
    await open();
    const unavailable = "现在没法用这个 Agent 对话。请重试；如果还是不行，重新打开 Catch。";
    expect((await screen.findAllByText(unavailable)).length).toBeGreaterThan(0);
    expectTechnicalDetails("adapter missing");
    expect(start).not.toHaveBeenCalled();
    const menu = await more();
    expect(within(menu).queryByRole("menuitem", { name: "在终端继续" })).toBeNull();
    expect(within(menu).getByRole("menuitem", { name: "复制上下文" })).toBeTruthy();
  });

  it("keeps permissions visible in simple mode and cancels them without granting", async () => {
    const data: FakeData = {
      ...testData,
      runtimes: [
        view({
          requests: [
            {
              id: "p1",
              kind: "permission",
              title: "Write notes",
              schema: null,
              choices: [{ id: "once", name: "Allow notes", kind: "allow_once" }],
            },
          ],
        }),
      ],
    };
    // As catch-chat answers a cancel: the request is withdrawn and the turn ends.
    const api = afterWrite(createFakeApi(data), "chatCancel", () =>
      nextSnapshot(data, view({ phase: "ready", stop_reason: "Cancelled" })),
    );
    const respond = vi.fn<typeof api.chatRespond>(api.chatRespond);
    renderApp(data, "zh", { ...api, chatRespond: respond });
    await open();
    expect(await screen.findByRole("button", { name: "Allow notes" })).toBeTruthy();
    expect(screen.getByText("Agent 正在等待你的授权").getAttribute("role")).toBe("status");
    expect(respond).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "停止" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Allow notes" })).toBeNull());
    expect(respond).not.toHaveBeenCalled();
    expect(api.callsOf("chatCancel")).toEqual([["r1"]]);
  });

  it("submits a required agent question with its exact option", async () => {
    const schema = JSON.stringify({
      type: "object",
      properties: { choice: { type: "string", title: "选择方案", enum: ["A", "B"] } },
      required: ["choice"],
    });
    const data: FakeData = {
      ...testData,
      runtimes: [view({ requests: [{ id: "q1", kind: "form", title: "Choose", choices: [], schema }] })],
    };
    // As catch-chat answers once the agent has the answer: the question is gone, the turn goes on.
    const api = afterWrite(createFakeApi(data), "chatRespond", () => nextSnapshot(data, view()));
    const respond = vi.fn<typeof api.chatRespond>(api.chatRespond);
    renderApp(data, "zh", { ...api, chatRespond: respond });
    await open();
    fireEvent.change(await screen.findByLabelText(/选择方案/), { target: { value: "B" } });
    expect(screen.getByText("Agent 正在等待你的回答").getAttribute("role")).toBe("status");
    fireEvent.click(screen.getByRole("button", { name: "提交回答" }));
    await waitFor(() =>
      expect(respond).toHaveBeenCalledWith(
        "r1",
        "q1",
        JSON.stringify({ action: "accept", content: { choice: "B" } }),
      ),
    );
    expect(await screen.findByText("进行中", { selector: "[role=status]" })).toBeTruthy();
  });

  it("omits cleared optional questions while keeping required answers", async () => {
    const schema = JSON.stringify({
      type: "object",
      properties: {
        choice: { type: "string", title: "必选方案", enum: ["A", "B"] },
        amount: { type: "number", title: "数量", minimum: 1 },
        note: { type: "string", title: "备注", minLength: 2 },
        option: { type: "string", title: "可选方案", enum: ["C"] },
      },
      required: ["choice"],
    });
    const data: FakeData = {
      ...testData,
      runtimes: [view({ requests: [{ id: "q2", kind: "form", title: "Choose", choices: [], schema }] })],
    };
    const api = createFakeApi(data);
    const respond = vi.fn<typeof api.chatRespond>(api.chatRespond);
    renderApp(data, "zh", { ...api, chatRespond: respond });
    await open();
    fireEvent.change(await screen.findByLabelText(/必选方案/), { target: { value: "A" } });
    for (const [label, value] of [
      ["数量", "2"],
      ["备注", "note"],
      ["可选方案", "C"],
    ]) {
      const field = screen.getByLabelText(label!);
      fireEvent.change(field, { target: { value } });
      fireEvent.change(field, { target: { value: "" } });
    }
    fireEvent.click(screen.getByRole("button", { name: "提交回答" }));
    await waitFor(() =>
      expect(respond).toHaveBeenCalledWith(
        "r1",
        "q2",
        JSON.stringify({ action: "accept", content: { choice: "A" } }),
      ),
    );
  });

  it("sends the edits to be redacted, previews the engine's hand-off, then starts it once", async () => {
    // The engine masks the token and marks the hand-off; the new agent starts in the source worktree.
    const markdown = '<!-- catch-relay:v2 {"context":29} -->\n继续处理 API_TOKEN=[REDACTED]\n\n再补一个测试';
    const started = view({
      runtime_id: "handed-off",
      agent: "codex",
      session_id: "new-1",
      cwd: first.cwd!,
      phase: "running",
    });
    const data: FakeData = {
      ...testData,
      sessionContext: handingOff.sessionContext,
      handoff: (_agent, _sessionId, target) => ({
        id: "handoff-1",
        target,
        cwd: first.cwd!,
        markdown,
        masked: 1,
      }),
      handoffStart: started,
    };
    const api = afterWrite(createFakeApi(data), "chatStartHandoff", () => {
      data.runtimes = [started];
    });
    const start = vi.fn<typeof api.chatStartHandoff>(api.chatStartHandoff);
    renderApp(data, "zh", { ...api, chatStartHandoff: start });
    await open();
    fireEvent.click(within(await more()).getByRole("menuitem", { name: "换个 Agent 接着做" }));
    const edit = await screen.findByLabelText("编辑上下文");
    await waitFor(() => expect((edit as HTMLTextAreaElement).disabled).toBe(false));
    fireEvent.change(edit, { target: { value: "继续处理 API_TOKEN=topsecret123" } });
    fireEvent.change(screen.getByLabelText("给新 Agent 的指令（选填）"), {
      target: { value: "再补一个测试" },
    });
    fireEvent.click(screen.getByRole("button", { name: "脱敏并预览" }));
    expect(await screen.findByText("确认最终发送内容")).toBeTruthy();
    // The edits go to the engine as written; the preview is its answer, not the draft.
    expect(api.callsOf("chatPrepareHandoff")).toEqual([
      [
        first.agent,
        first.session_id,
        "codex",
        { context: "继续处理 API_TOKEN=topsecret123", instruction: "再补一个测试" },
        null,
      ],
    ]);
    expect(screen.queryByText(/topsecret123/)).toBeNull();
    expect(screen.getByText(/catch-relay:v2/).textContent).toBe(markdown);
    expect(start).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "发送并开始" }));
    await waitFor(() => expect(start.mock.calls).toEqual([["handoff-1"]]));
    // The pane follows the new connection.
    expect(await screen.findByRole("textbox", { name: "给 Agent 的消息" })).toBeTruthy();
  });
});
