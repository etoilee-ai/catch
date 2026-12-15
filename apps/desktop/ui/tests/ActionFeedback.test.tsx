import { QueryClient, useQuery } from "@tanstack/react-query";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { useApi } from "../src/api";
import { EntryCopyButton } from "../src/features/projects/conversation/EntryCopyButton";
import { RequestCard } from "../src/features/projects/conversation/RequestCard";
import { appKeys, syncStateQuery } from "../src/queries/app";
import { ReadError } from "../src/widgets/ReadError";
import { SourceSetup } from "../src/widgets/SourceSetup";
import { SyncFailure, useSyncFailure } from "../src/widgets/SyncFailure";
import { failedSync, readyRuntime, testData } from "./fixture";
import { renderApp } from "./renderApp";
import { afterWrite, nextSnapshot } from "./support/engine-answers";
import { createFakeApi, type FakeData } from "./support/fakeApi";
import { renderWithProviders } from "./support/renderWithProviders";

// jsdom has no viewport measurements; every transcript row is drawn, as a tall enough pane would.
vi.mock(
  "../src/features/projects/conversation/useTranscriptVirtualizer",
  () => import("./support/virtualizer"),
);

afterEach(cleanup);

const first = testData.sessions[0]!;
const open = async () => fireEvent.click(await screen.findByRole("button", { name: /^登录页在 Safari/ }));
const busy = (button: HTMLElement) => button.getAttribute("aria-busy") === "true";

/** An answer the test releases when it wants the action to finish. */
function held<T>(answer: () => Promise<T>) {
  let release = () => {};
  const call = vi.fn<() => Promise<T>>(
    () =>
      new Promise<T>((done, fail) => {
        release = () => void answer().then(done, fail);
      }),
  );
  return { call, release: () => release() };
}

describe("a conversation action shows it runs until it is answered", () => {
  it("停止 turns and takes no second click until the agent answers", async () => {
    const running = readyRuntime(first.session_id, { phase: "running", turn: 1 });
    const data: FakeData = { ...testData, runtimes: [running] };
    // As catch-chat answers once the agent stops: the connection is ready again.
    const api = afterWrite(createFakeApi(data), "chatCancel", () =>
      nextSnapshot(data, { ...running, phase: "ready", stop_reason: "Cancelled" }),
    );
    const cancel = held(() => api.chatCancel(running.runtime_id));
    renderApp(data, "zh", { ...api, chatCancel: cancel.call });
    await open();
    const stop = await screen.findByRole("button", { name: "停止" });
    stop.focus();
    fireEvent.click(stop);
    await waitFor(() => expect(busy(stop)).toBe(true));
    expect(stop).toHaveProperty("disabled", false);
    expect(stop.getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(stop);
    fireEvent.click(stop);
    expect(cancel.call).toHaveBeenCalledTimes(1);
    cancel.release();
    await waitFor(() => expect(screen.queryByRole("button", { name: "停止" })).toBeNull());
    expect(api.callsOf("chatCancel")).toEqual([[running.runtime_id]]);
  });

  it("重新连接 stays in place while it reconnects and holds the other ways out", async () => {
    const failed = readyRuntime(first.session_id, {
      phase: "failed",
      turn: 1,
      error: { kind: "chat_issue", reason: { code: "connection_closed" } },
    });
    const data: FakeData = { ...testData, runtimes: [failed] };
    // Reconnecting closes the failed connection; the conversation then opens on a new one.
    const reopened = readyRuntime(first.session_id, { runtime_id: "runtime-s1-again" });
    const api = afterWrite(createFakeApi(data), "chatClose", () => {
      data.runtimes = [reopened];
    });
    const close = held(() => api.chatClose(failed.runtime_id));
    renderApp(data, "zh", { ...api, chatClose: close.call });
    await open();
    fireEvent.click(await screen.findByRole("button", { name: "重新连接" }));
    const reconnect = screen.getByRole("button", { name: "重新连接" });
    await waitFor(() => expect(busy(reconnect)).toBe(true));
    expect(screen.getByRole("button", { name: "用这段上下文新开对话" })).toHaveProperty("disabled", true);
    expect(screen.getByRole("button", { name: "关闭连接" })).toHaveProperty("disabled", true);
    close.release();
    expect(await screen.findByRole("textbox", { name: "给 Agent 的消息" })).toBeTruthy();
    expect(api.callsOf("chatClose")).toEqual([[failed.runtime_id]]);
    expect(api.callsOf("chatOpen")).toContainEqual([first.agent, first.session_id]);
  });

  it("复制上下文 says it is copying and copies once however often it is asked", async () => {
    // The engine writes the conversation's context and masks it.
    const markdown = "> 登录页在 Safari 上白屏，帮我查一下原因。\n";
    const api = createFakeApi({ ...testData, sessionContext: { markdown, masked: 0 } });
    const copied = vi.fn<typeof api.chatCopy>(async () => {});
    const context = held(() => api.sessionContext(first.agent, first.session_id, "zh"));
    renderApp(testData, "zh", { ...api, chatCopy: copied, sessionContext: context.call });
    await open();
    const more = () => {
      fireEvent.click(screen.getByRole("button", { name: "换个 Agent 接着做或复制上下文" }));
      return within(screen.getByRole("menu")).getByRole("menuitem", { name: "复制上下文" });
    };
    await screen.findByRole("button", { name: "换个 Agent 接着做或复制上下文" });
    fireEvent.click(more());
    expect(await screen.findByText("正在复制对话上下文")).toBeTruthy();
    fireEvent.click(more());
    context.release();
    expect(await screen.findByText(/^已复制对话上下文。/)).toBeTruthy();
    expect(context.call).toHaveBeenCalledTimes(1);
    expect(copied.mock.calls).toEqual([[markdown]]);
  });
});

describe("the quit question", () => {
  // jsdom has no modal dialogs; the question only needs to be open.
  const show = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, "showModal");
  beforeAll(() =>
    Object.defineProperty(HTMLDialogElement.prototype, "showModal", {
      configurable: true,
      value: function (this: HTMLDialogElement) {
        this.open = true;
      },
    }),
  );
  afterAll(() =>
    show
      ? Object.defineProperty(HTMLDialogElement.prototype, "showModal", show)
      : Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal"),
  );

  it("取消 turns while it runs and says when it could not cancel", async () => {
    const data: FakeData = { ...testData, quitStatus: { kind: "asking", conversations: 2 } };
    const api = createFakeApi(data);
    const cancel = held<void>(() => Promise.reject({ kind: "failed", message: "window gone" }));
    renderApp(data, "zh", { ...api, cancelQuit: cancel.call }, "home");
    const question = await screen.findByRole("alertdialog", { name: "关闭 Catch？" });
    fireEvent.click(within(question).getByRole("button", { name: "取消" }));
    const stay = within(question).getByRole("button", { name: "取消" });
    await waitFor(() => expect(busy(stay)).toBe(true));
    expect(within(question).getByRole("button", { name: "继续关闭" })).toHaveProperty("disabled", true);
    cancel.release();
    expect(await within(question).findByRole("alert")).toHaveProperty(
      "textContent",
      expect.stringContaining("没能取消关闭"),
    );
    expect(busy(stay)).toBe(false);
  });

  it("仍然退出 turns while it runs and says when it could not quit", async () => {
    const data: FakeData = { ...testData, quitStatus: { kind: "asking", conversations: 1 } };
    // As the shell answers when it cannot confirm that the agents exited.
    const confirmQuit = async () => {
      data.quitStatus = { kind: "failed", reason: "unconfirmed" };
      throw { kind: "shutdown", reason: "unconfirmed" };
    };
    const api = createFakeApi(data, { confirmQuit });
    const leave = held<void>(() => Promise.reject({ kind: "failed", message: "exit refused" }));
    renderApp(data, "zh", { ...api, quitAnyway: leave.call }, "home");
    fireEvent.click(await screen.findByRole("button", { name: "继续关闭" }));
    const quitAnyway = await screen.findByRole("button", { name: "仍然退出" });
    fireEvent.click(quitAnyway);
    await waitFor(() => expect(busy(quitAnyway)).toBe(true));
    expect(screen.getByRole("button", { name: "重试" })).toHaveProperty("disabled", true);
    leave.release();
    expect((await screen.findByRole("alert")).textContent).toContain("没能退出");
    expect(leave.call).toHaveBeenCalledTimes(1);
  });
});

describe("the remaining actions turn in place", () => {
  it("a message's copy turns in place of its icon and keeps its focus", async () => {
    const copied = held(() => Promise.resolve());
    renderWithProviders(<EntryCopyButton copied={false} copy={copied.call} />, {
      api: createFakeApi(testData),
    });
    const copy = screen.getByRole("button", { name: "复制（脱敏）" });
    copy.focus();
    fireEvent.click(copy);
    await waitFor(() => expect(busy(copy)).toBe(true));
    // The spinner follows once the wait is long enough to see.
    await waitFor(() => expect(copy.querySelector(".spinner")).not.toBeNull());
    expect(document.activeElement).toBe(copy);
    copied.release();
    await waitFor(() => expect(busy(copy)).toBe(false));
    await waitFor(() => expect(copy.querySelector(".spinner")).toBeNull());
  });

  it("在 Finder 中显示 turns until the file manager answers, once, and keeps its focus", async () => {
    const api = createFakeApi(testData);
    const reveal = held(() => Promise.resolve());
    renderApp(testData, "zh", { ...api, revealArtifact: reveal.call });
    const rail = screen.getByRole("navigation", { name: "页面" });
    fireEvent.click(within(rail).getByRole("button", { name: "资料" }));
    const show = (await screen.findAllByRole("button", { name: "在 Finder 中显示" })).find(
      (button) => !(button as HTMLButtonElement).disabled,
    )!;
    show.focus();
    fireEvent.click(show);
    await waitFor(() => expect(busy(show)).toBe(true));
    fireEvent.click(show);
    expect(document.activeElement).toBe(show);
    reveal.release();
    await waitFor(() => expect(busy(show)).toBe(false));
    expect(reveal.call).toHaveBeenCalledTimes(1);
  });

  it("发送并开始 keeps its label and turns while the hand-off starts", async () => {
    // The engine masks the edited context and gives the hand-off an id to start it by.
    const data: FakeData = {
      ...testData,
      sessionContext: { markdown: "> 登录页在 Safari 上白屏\n", masked: 0 },
      handoff: (_agent, _sessionId, target, text, cwd) => ({
        id: "handoff-1",
        target,
        cwd: cwd ?? first.cwd ?? "",
        markdown: text.context,
        masked: 0,
      }),
    };
    const api = createFakeApi(data);
    const start = held(() => new Promise<never>(() => {}));
    renderApp(data, "zh", { ...api, chatStartHandoff: start.call });
    await open();
    fireEvent.click(await screen.findByRole("button", { name: "换个 Agent 接着做或复制上下文" }));
    fireEvent.click(within(screen.getByRole("menu")).getByRole("menuitem", { name: "换个 Agent 接着做" }));
    const edit = await screen.findByLabelText("编辑上下文");
    await waitFor(() => expect((edit as HTMLTextAreaElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole("button", { name: "脱敏并预览" }));
    const send = await screen.findByRole("button", { name: "发送并开始" });
    fireEvent.click(send);
    await waitFor(() => expect(busy(send)).toBe(true));
    expect(send.textContent).toBe("发送并开始");
    expect(screen.getByRole("button", { name: "返回编辑" })).toHaveProperty("disabled", true);
    expect(start.call.mock.calls).toEqual([["handoff-1"]]);
  });
});

describe("buttons that used to swap their words or disable themselves", () => {
  it("a read failure's 重试 stays busy until the read answers, and retries once", async () => {
    const read = held(() => Promise.resolve());
    renderWithProviders(
      <ReadError title="读不到" error={{ kind: "failed", message: "x" }} onRetry={read.call} />,
      { api: createFakeApi(testData) },
    );
    const retry = screen.getByRole("button", { name: "重试" });
    fireEvent.click(retry);
    fireEvent.click(retry);
    await waitFor(() => expect(busy(retry)).toBe(true));
    expect(read.call).toHaveBeenCalledTimes(1);
    read.release();
    await waitFor(() => expect(busy(retry)).toBe(false));
  });

  it("only the answer the user pressed turns; the others wait", async () => {
    const api = createFakeApi(testData);
    const respond = held(() => Promise.resolve());
    renderWithProviders(
      <RequestCard
        runtimeId="r1"
        request={{
          id: "p1",
          kind: "permission",
          title: "Write notes",
          schema: null,
          choices: [
            { id: "once", name: "Allow", kind: "allow_once" },
            { id: "no", name: "Deny", kind: "reject_once" },
          ],
        }}
      />,
      { api: { ...api, chatRespond: respond.call } },
    );
    const allow = screen.getByRole("button", { name: "允许一次" });
    const deny = screen.getByRole("button", { name: "拒绝" });
    fireEvent.click(allow);
    await waitFor(() => expect(busy(allow)).toBe(true));
    expect(busy(deny)).toBe(false);
    expect(deny).toHaveProperty("disabled", true);
    respond.release();
    await waitFor(() => expect(busy(allow)).toBe(false));
  });
});

describe("buttons that waited disabled for their own action", () => {
  function SyncPage() {
    const api = useApi();
    return <SyncFailure failure={useSyncFailure(useQuery(syncStateQuery(api)).data)} />;
  }

  /** Lets the command and the read after it answer. */
  const settle = () => act(() => new Promise((done) => setTimeout(done, 20)));

  it("the sync failure's 重试 turns until the sync it asked for ends, not until the request returns", async () => {
    const data: FakeData = { ...testData, sync: failedSync("disk I/O error") };
    const client = new QueryClient();
    // As the shell does, the command shows the sync starting before it returns; the thread has not
    // announced it yet.
    const api = afterWrite(createFakeApi(data), "retrySync", () => {
      data.sync = { state: "starting" };
    });
    renderWithProviders(<SyncPage />, { api, client });
    fireEvent.click(await screen.findByRole("button", { name: "重试" }));
    await settle();
    expect(screen.getByText("正在重新同步会话")).toBeTruthy();
    expect(busy(screen.getByRole("button", { name: "重试" }))).toBe(true);
    data.sync = failedSync("disk I/O error");
    await act(() => client.invalidateQueries({ queryKey: appKeys.syncState }));
    expect(await screen.findByText("暂时无法同步会话")).toBeTruthy();
    expect(busy(screen.getByRole("button", { name: "重试" }))).toBe(false);
  });

  it("a retry already over when the page reads it ends the press, even with the same failure", async () => {
    const failed = failedSync("disk I/O error");
    const data: FakeData = { ...testData, sync: failed };
    // The retry started and failed the same way before the read after the command.
    const api = afterWrite(createFakeApi(data), "retrySync", () => {
      data.sync = { ...failed };
    });
    renderWithProviders(<SyncPage />, { api });
    fireEvent.click(await screen.findByRole("button", { name: "重试" }));
    await settle();
    expect(api.callsOf("retrySync")).toHaveLength(1);
    expect(screen.getByText("暂时无法同步会话")).toBeTruthy();
    expect(busy(screen.getByRole("button", { name: "重试" }))).toBe(false);
  });

  it("only the install guide the user pressed turns; the others stay ready", async () => {
    const opened = held(() => Promise.resolve());
    renderWithProviders(<SourceSetup />, {
      api: createFakeApi(testData, { openExternalUrl: opened.call }),
    });
    const claude = await screen.findByRole("button", { name: "安装 Claude Code CLI" });
    const codex = screen.getByRole("button", { name: "安装 Codex CLI" });
    claude.focus();
    fireEvent.click(claude);
    await waitFor(() => expect(busy(claude)).toBe(true));
    expect(document.activeElement).toBe(claude);
    expect(busy(codex)).toBe(false);
    expect(codex).toHaveProperty("disabled", false);
    opened.release();
    await waitFor(() => expect(busy(claude)).toBe(false));
  });

  it("install guides opened together each wait and fail on their own", async () => {
    const answers = new Map<string, { fail: (error: unknown) => void; done: () => void }>();
    const openExternalUrl = vi.fn<(url: string) => Promise<void>>(
      (url: string) =>
        new Promise<void>((done, fail) => {
          answers.set(url, { fail, done });
        }),
    );
    renderWithProviders(<SourceSetup />, { api: createFakeApi(testData, { openExternalUrl }) });
    const claude = await screen.findByRole("button", { name: "安装 Claude Code CLI" });
    const codex = screen.getByRole("button", { name: "安装 Codex CLI" });
    fireEvent.click(claude);
    fireEvent.click(codex);
    await waitFor(() => expect(busy(claude) && busy(codex)).toBe(true));
    const [claudeUrl, codexUrl] = openExternalUrl.mock.calls.map(([url]) => url);
    await act(async () => answers.get(claudeUrl!)!.fail({ kind: "failed", message: "no browser" }));
    // The failure names its guide, follows the buttons and describes the button that failed.
    const problem = await screen.findByRole("alert");
    expect(problem.textContent).toContain("没能打开 Claude Code CLI 的安装指引");
    expect(claude.getAttribute("aria-describedby")).toBe(problem.id);
    expect(codex.getAttribute("aria-describedby")).toBeNull();
    expect(codex.compareDocumentPosition(problem) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(busy(claude)).toBe(false);
    expect(busy(codex)).toBe(true);
    await act(async () => answers.get(codexUrl!)!.done());
    await waitFor(() => expect(busy(codex)).toBe(false));
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    // Opening it again clears its failure until it answers.
    fireEvent.click(claude);
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  });
});
