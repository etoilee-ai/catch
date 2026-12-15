import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ChatSnapshot } from "../src/api/chat-api";
import { handingOff, readyRuntime, testData } from "./fixture";
import { announcing, renderApp } from "./renderApp";
import { afterWrite } from "./support/engine-answers";
import { createFakeApi, type FakeApi, type FakeData } from "./support/fakeApi";
import { expectTechnicalDetails } from "./support/technicalDetails";

afterEach(cleanup);
const first = testData.sessions[0]!;
const open = async () => fireEvent.click(await screen.findByRole("button", { name: /^登录页在 Safari/ }));

it("falls back to archive recovery when a missing-CLI conversation loses its source", async () => {
  const history = {
    agent: first.agent,
    session_id: first.session_id,
    cwd: first.cwd,
    source_available: true,
    entries: [],
    notice: null,
  };
  const data: FakeData = {
    ...testData,
    histories: [history],
    chatOpenFailure: {
      kind: "chat_setup",
      reason: { code: "missing_cli", program: "claude", override_variable: "CATCH_CLAUDE_PATH" },
    },
  };
  const observed = announcing(createFakeApi(data));
  renderApp(data, "zh", observed.api);
  await open();
  fireEvent.click(await screen.findByRole("button", { name: "接着做" }));
  await screen.findByRole("heading", { name: "需要安装 Claude Code CLI" });
  history.source_available = false;
  await act(async () => observed.announce({ data: true }));
  expect(await screen.findByRole("button", { name: "用这段上下文新开对话" })).toBeTruthy();
});

/**
 * The fake over `data` whose `chatOpen` answers `opened` in turn, as catch-chat answers each try:
 * every call puts the next connection in `runtimes`. Closing a connection leaves none open.
 */
function reconnecting(data: FakeData, ...opened: ChatSnapshot[]): FakeApi {
  const opens = afterWrite(createFakeApi(data), "chatOpen", () => {
    const next = opened.shift();
    if (next !== undefined) data.runtimes = [next];
  });
  return afterWrite(opens, "chatClose", () => {
    data.runtimes = [];
  });
}

/** The context the engine writes for the conversation, which a new conversation starts from. */
const { sessionContext } = handingOff;

describe("agent setup recovery", () => {
  it.each(
    (
      [
        {
          problem: "runtime",
          reason: { code: "cli_launch", path: "/test/bin/selected-cli", problem: "missing_runtime" },
          detail: "/test/bin/selected-cli",
          text: "这个 CLI 缺少运行所需的 Node.js。请为它安装 Node.js，或按原安装方式修复后重试。",
        },
        {
          problem: "verification",
          reason: {
            code: "cli_verification",
            detail:
              "DesktopDiagnostic { target: Native, stage: SignatureValidation, os_status: Some(-67061) }",
          },
          detail: "DesktopDiagnostic { target: Native, stage: SignatureValidation, os_status: Some(-67061) }",
          text: "无法验证这个 CLI 的签名或位置。请检查安装状态后重试。",
        },
      ] as const
    ).flatMap((sample) => (["command", "capability"] as const).map((entry) => ({ ...sample, entry }))),
  )(
    "shows CLI $problem advice through $entry recovery without starting maintenance",
    async ({ entry, reason, detail, text }) => {
      const data: FakeData = {
        ...testData,
        chatOpenFailure: entry === "command" ? { kind: "chat_setup", reason } : undefined,
        capabilities: testData.agents.map(({ id }) => ({
          agent: id,
          available: entry !== "capability" || id !== first.agent,
          reason: null,
          setup_issue: null,
          setup_failure: entry === "capability" && id === first.agent ? reason : undefined,
          shutdown: null,
        })),
      };
      const api = createFakeApi(data);
      renderApp(data, "zh", api);
      await open();
      if (entry === "command") fireEvent.click(await screen.findByRole("button", { name: "接着做" }));
      await screen.findByText(text);
      expectTechnicalDetails(detail);
      expect(api.callsOf("chatInstallCli")).toEqual([]);
      expect(api.callsOf("chatUpdateCli")).toEqual([]);
      expect(api.callsOf("chatCliAuthStatus")).toEqual([]);
      expect(api.callsOf("chatPrompt")).toEqual([]);
      expect(screen.queryByRole("button", { name: "安装 Claude Code CLI" })).toBeNull();
      expect(screen.queryByRole("button", { name: "登录 Claude Code" })).toBeNull();
    },
  );

  it.each([
    ["spawn_failed", "无法启动 Agent 适配器。请检查可执行文件权限，或重新安装 Catch。"],
    ["transport_closed", "Agent 在连接准备好前断开。请重试；若仍失败，请更新 Agent CLI 和 Catch。"],
    ["timed_out", "Agent 未能及时完成连接准备。请重试；若仍无响应，请在终端检查 Agent CLI 能否运行。"],
    ["protocol", "Agent 返回了通信协议错误。请更新 Agent CLI 和 Catch 后重试。"],
    ["other", "Agent 未能准备好会话。请查看详情后重试。"],
  ] as const)("explains startup %s while keeping diagnostics collapsed", async (reason, text) => {
    const failed = readyRuntime(first.session_id, {
      phase: "failed",
      error: {
        kind: "chat_issue",
        reason: {
          code: "startup_failed",
          stage: "initialize",
          reason,
          exit_status: reason === "transport_closed" ? "exit status: 7" : null,
          detail: "adapter startup diagnostic",
        },
      },
    });
    const data: FakeData = { ...testData, runtimes: [failed] };
    const api = reconnecting(data, readyRuntime(first.session_id));
    renderApp(data, "zh", api);
    await open();
    expect(await screen.findByText(text)).toBeTruthy();
    expectTechnicalDetails(/阶段：初始化连接[\s\S]*adapter startup diagnostic/);
    fireEvent.click(screen.getByRole("button", { name: "重新连接" }));
    await screen.findByRole("textbox", { name: "给 Agent 的消息" });
    expect(api.callsOf("chatClose")).toEqual([[failed.runtime_id]]);
  });

  it.each([
    ["missing_cli", "需要安装 Claude Code CLI"],
    ["old_cli", "需要更新 Claude Code CLI"],
  ] as const)(
    "disables resume for %s until rechecking succeeds, keeping alternatives available",
    async (issue, title) => {
      // The shell reports an installation or version issue for this conversation's agent.
      const capabilities = (missing: boolean) =>
        testData.agents.map(({ id }) => ({
          agent: id,
          available: !(missing && id === first.agent),
          reason: null,
          setup_issue: missing && id === first.agent ? issue : null,
          shutdown: null,
        }));
      const data: FakeData = { ...testData, capabilities: capabilities(true) };
      const api = reconnecting(data, readyRuntime(first.session_id));
      const guide = vi.fn<typeof api.openExternalUrl>().mockResolvedValue(undefined);
      renderApp(data, "zh", { ...api, openExternalUrl: guide });
      await open();
      await screen.findByRole("heading", { name: title });
      const start = screen.getByRole("button", { name: "接着做" });
      expect(start).toHaveProperty("disabled", true);
      fireEvent.click(start);
      fireEvent.click(screen.getByRole("button", { name: "换个 Agent 接着做或复制上下文" }));
      expect(screen.getByRole("menuitem", { name: "换个 Agent 接着做" })).toHaveProperty("disabled", false);
      expect(screen.getByRole("menuitem", { name: "复制上下文" })).toHaveProperty("disabled", false);
      fireEvent.keyDown(document.body, { key: "Escape" });
      if (issue === "missing_cli") fireEvent.click(screen.getByRole("button", { name: "查看安装步骤" }));
      await waitFor(() =>
        expect(guide.mock.calls).toEqual(
          issue === "missing_cli" ? [["https://code.claude.com/docs/en/quickstart"]] : [],
        ),
      );
      expect(screen.queryByRole("button", { name: "查看更新步骤" })).toBeNull();
      expect(api.callsOf("chatOpen")).toEqual([]);
      // The user installed it: the shell's next check finds it.
      data.capabilities = capabilities(false);
      fireEvent.click(
        await screen.findByRole("button", { name: issue === "old_cli" ? "检查并继续" : "重新检查" }),
      );
      await waitFor(() => expect(screen.queryByRole("heading", { name: title })).toBeNull());
      if (issue === "missing_cli") fireEvent.click(start);
      const input = await screen.findByRole("textbox", { name: "给 Agent 的消息" });
      await waitFor(() => expect(document.activeElement).toBe(input));
      expect(api.callsOf("chatOpen")).toEqual([[first.agent, first.session_id]]);
    },
  );

  it("keeps localized CLI version details available inside setup recovery", async () => {
    renderApp(
      testData,
      "zh",
      createFakeApi(testData, {
        chatCapabilities: async () => [
          {
            agent: first.agent,
            available: false,
            reason: null,
            setup_issue: "old_cli",
            setup_failure: { code: "old_cli", agent: "Claude Code", version: "1.0.0", minimum: "2.0.0" },
            shutdown: null,
          },
        ],
      }),
    );
    await open();

    const toggle = await screen.findByRole("button", { name: "详情" });
    expect(toggle.closest(".chat-recovery")).not.toBeNull();
    expectTechnicalDetails(/CLI 1\.0\.0 版本过旧。请更新到 2\.0\.0/);
  });

  it("disables resume when checking agent availability fails and enables it after retry", async () => {
    const api = reconnecting({ ...testData }, readyRuntime(first.session_id));
    const capabilities = vi
      .fn<typeof api.chatCapabilities>()
      .mockRejectedValueOnce(new Error("availability check failed"))
      .mockImplementation(api.chatCapabilities);
    renderApp(testData, "zh", { ...api, chatCapabilities: capabilities });
    await open();
    const retry = await screen.findByRole("button", { name: "重试" });
    const start = screen.getByRole("button", { name: "接着做" });
    expect(start).toHaveProperty("disabled", true);
    fireEvent.click(start);
    expect(api.callsOf("chatOpen")).toEqual([]);
    fireEvent.click(retry);
    await waitFor(() => expect(start).toHaveProperty("disabled", false));
    fireEvent.click(start);
    await screen.findByRole("textbox", { name: "给 Agent 的消息" });
    expect(api.callsOf("chatOpen")).toEqual([[first.agent, first.session_id]]);
  });

  it.each(["login", "check"] as const)(
    "recovers the original session after %s without sending a prompt",
    async (action) => {
      const data: FakeData = { ...testData };
      // The agent asks for a login first; once the user signed in elsewhere it connects.
      const login = readyRuntime(first.session_id, {
        runtime_id: "runtime-login",
        phase: "failed",
        auth_required: true,
        error: { kind: "diagnostic", message: "Authentication required" },
      });
      const api = reconnecting(data, login, readyRuntime(first.session_id));
      const prompt = vi.fn<typeof api.chatPrompt>(api.chatPrompt);
      const confirmed = { failure: null, authentication: "authenticated", detail: null } as const;
      const signIn = vi.fn<typeof api.chatInstallCli>().mockResolvedValue(confirmed);
      const check = vi.fn<typeof api.chatCliAuthStatus>().mockResolvedValue(confirmed);
      renderApp(data, "zh", { ...api, chatPrompt: prompt, chatInstallCli: signIn, chatCliAuthStatus: check });
      await open();
      const start = await screen.findByRole("button", { name: "接着做" });
      await waitFor(() => expect(start).toHaveProperty("disabled", false));
      fireEvent.click(start);
      expect(await screen.findByRole("heading", { name: /需要登录/ })).toBeTruthy();
      expectTechnicalDetails("Authentication required");
      fireEvent.click(
        screen.getByRole("button", { name: action === "login" ? /^登录 / : "我已登录，重新检查" }),
      );
      const input = await screen.findByRole("textbox", { name: "给 Agent 的消息" });
      await waitFor(() => expect(document.activeElement).toBe(input));
      expect(signIn.mock.calls).toEqual(action === "login" ? [[first.agent, true]] : []);
      expect(check.mock.calls).toEqual(action === "check" ? [[first.agent]] : []);
      expect(api.callsOf("chatClose")).toEqual([[login.runtime_id]]);
      expect(api.callsOf("chatOpen")).toEqual([
        [first.agent, first.session_id],
        [first.agent, first.session_id],
      ]);
      expect(prompt).not.toHaveBeenCalled();
    },
  );

  it("says what to check when a request failed, with the agent's words behind 「详情」", async () => {
    const error = {
      kind: "chat_issue" as const,
      reason: { code: "request_failed" as const, detail: "429 Too Many Requests" },
    };
    const data: FakeData = {
      ...testData,
      runtimes: [readyRuntime(first.session_id, { turn: 1, phase: "failed", error })],
    };
    renderApp(data, "zh", createFakeApi(data));
    await open();
    expect(
      await screen.findByText("Agent 已结束请求。请先查看历史记录确认消息是否已发送，再决定是否重试。"),
    ).toBeTruthy();
    expectTechnicalDetails("429 Too Many Requests");
  });

  it("offers in-app recovery when the agent fails while reopening the conversation", async () => {
    const error = "The agent could not reload this conversation.";
    const failed = readyRuntime(first.session_id, {
      phase: "failed",
      error: { kind: "diagnostic", message: error },
    });
    const data: FakeData = { ...testData, sessionContext, runtimes: [failed] };
    const api = reconnecting(data, readyRuntime(first.session_id, { runtime_id: "runtime-again" }));
    const prompt = vi.fn<typeof api.chatPrompt>(api.chatPrompt);
    renderApp(data, "zh", { ...api, chatPrompt: prompt });
    await open();
    // Raw recovery errors wait, collapsed, behind 「详情」.
    await screen.findByRole("button", { name: "详情" });
    expectTechnicalDetails(error);
    expect(screen.getByRole("button", { name: "用这段上下文新开对话" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "重新连接" }));
    const input = await screen.findByRole("textbox", { name: "给 Agent 的消息" });
    await waitFor(() => expect(document.activeElement).toBe(input));
    expect(api.callsOf("chatClose")).toEqual([[failed.runtime_id]]);
    expect(prompt).not.toHaveBeenCalled();
  });

  it("shows Catch's typed runtime recovery reason in the UI language", async () => {
    const failed = readyRuntime(first.session_id, {
      phase: "failed",
      error: { kind: "chat_issue", reason: { code: "connection_closed" } },
    });
    const data: FakeData = { ...testData, runtimes: [failed] };
    renderApp(data, "zh", createFakeApi(data));
    await open();
    expect(await screen.findByText("Agent 连接已关闭。请先查看历史记录确认消息是否已发送。")).toBeTruthy();
  });

  it("says why 接着做 could not open the conversation and offers a new one with its context", async () => {
    // The record names no working directory, so the agent has nowhere to start.
    const data: FakeData = {
      ...testData,
      sessionContext,
      pickedDirectory: "/tmp/new-worktree",
      chatOpenFailure: { kind: "chat_directory", path: null },
      histories: [
        {
          agent: first.agent,
          session_id: first.session_id,
          cwd: null,
          source_available: true,
          entries: [],
          notice: null,
        },
      ],
    };
    const api = createFakeApi(data);
    renderApp(data, "zh", api);
    await open();
    const resume = await screen.findByRole("button", { name: "接着做" });
    await waitFor(() => expect(resume.hasAttribute("disabled")).toBe(false));
    fireEvent.click(resume);
    const failed = (await screen.findByText("找不到原来的工作目录")).closest<HTMLElement>("[role=alert]")!;
    fireEvent.click(within(failed).getByRole("button", { name: "选择工作目录" }));
    expect(await screen.findByRole("region", { name: "检查将发送的上下文" })).toBeTruthy();
    expect(api.callsOf("chatOpen")).toEqual([[first.agent, first.session_id]]);
    expect(api.callsOf("pickDirectory")).toHaveLength(1);
  });

  it("keeps the draft and last selected directory when the recovery picker is cancelled", async () => {
    // The conversation's working directory is gone.
    const data: FakeData = {
      ...testData,
      sessionContext,
      chatOpenFailure: { kind: "chat_directory", path: first.cwd },
      pickedDirectory: "/tmp/worktree moved",
    };
    const api = createFakeApi(data);
    const pickDirectory = vi.fn<typeof api.pickDirectory>(api.pickDirectory).mockResolvedValueOnce(null);
    renderApp(data, "zh", { ...api, pickDirectory });
    await open();
    const resume = await screen.findByRole("button", { name: "接着做" });
    await waitFor(() => expect(resume.hasAttribute("disabled")).toBe(false));
    fireEvent.click(resume);
    expect(await screen.findByText("找不到原来的工作目录")).toBeTruthy();
    const choose = screen.getByRole("button", { name: "选择工作目录" });
    fireEvent.click(choose);
    await waitFor(() => expect(choose.hasAttribute("disabled")).toBe(false));
    expect(screen.queryByLabelText("编辑上下文")).toBeNull();
    fireEvent.click(choose);
    const edit = await screen.findByLabelText<HTMLTextAreaElement>("编辑上下文");
    await waitFor(() => expect(edit.disabled).toBe(false));
    const edited = edit.value + "继续验证旧上下文。";
    fireEvent.change(edit, { target: { value: edited } });

    expect(edit.value).toContain("登录页在 Safari 上白屏");
    expect(await screen.findByText(data.pickedDirectory!)).toBeTruthy();
    pickDirectory.mockResolvedValueOnce(null);
    const chooseAnother = screen.getByRole("button", { name: "选择工作目录" });
    fireEvent.click(chooseAnother);
    await waitFor(() => expect(chooseAnother.hasAttribute("disabled")).toBe(false));
    expect(screen.getByText(data.pickedDirectory!)).toBeTruthy();
    expect(edit.value).toBe(edited);
  });

  it("reopens the same Codex conversation after the other client releases it", async () => {
    const codex = testData.sessions[1]!;
    // Another client writes to the conversation; once it lets go, the connection opens.
    const occupied = readyRuntime(codex.session_id, {
      runtime_id: "runtime-occupied",
      phase: "occupied",
      error: { kind: "diagnostic", message: "Invalid request: thread_active_writer" },
    });
    const data: FakeData = { ...testData };
    const api = reconnecting(data, occupied, readyRuntime(codex.session_id, { can_steer: true }));
    const chatOpen = vi.fn<typeof api.chatOpen>(api.chatOpen);
    const chatPrompt = vi.fn<typeof api.chatPrompt>(api.chatPrompt);
    renderApp(data, "zh", { ...api, chatOpen, chatPrompt });
    fireEvent.click(await screen.findByRole("button", { name: /^给购物车加上数量上限/ }));
    const start = await screen.findByRole("button", { name: "接着做" });
    await waitFor(() => expect(start).toHaveProperty("disabled", false));
    fireEvent.click(start);
    expect(await screen.findByRole("heading", { name: "这条对话已在别处打开" })).toBeTruthy();
    expect(screen.queryByRole("region", { name: /^要处理（/ })).toBeNull();
    expect(screen.queryByRole("textbox", { name: "给 Agent 的消息" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "重新连接" }));
    const input = await screen.findByRole("textbox", { name: "给 Agent 的消息" });
    await waitFor(() => expect(document.activeElement).toBe(input));
    expect(chatOpen.mock.calls).toEqual([
      ["codex", codex.session_id],
      ["codex", codex.session_id],
    ]);
    expect(chatPrompt).not.toHaveBeenCalled();
  });
});
