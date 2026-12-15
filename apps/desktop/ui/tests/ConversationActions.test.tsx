import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ChatSnapshot } from "../src/api/chat-api";
import { handingOff, readyRuntime, testData } from "./fixture";
import { renderApp } from "./renderApp";
import { afterWrite } from "./support/engine-answers";
import { createFakeApi, type FakeApi, type FakeData } from "./support/fakeApi";
import { expectTechnicalDetails, sentenceText } from "./support/technicalDetails";

afterEach(cleanup);
const moreLabel = "换个 Agent 接着做或复制上下文";
const first = testData.sessions[0]!;
const open = async () => fireEvent.click(await screen.findByRole("button", { name: /^登录页在 Safari/ }));

/** The fake over `data`, whose 接着做 opens `runtime`, as catch-chat answers `chatOpen`. */
function opening(data: FakeData, runtime: ChatSnapshot): FakeApi {
  return afterWrite(createFakeApi(data), "chatOpen", () => {
    data.runtimes = [runtime];
  });
}

describe("conversation action stages", () => {
  it("keeps login recovery out of an active handoff without closing the original connection", async () => {
    const data: FakeData = { ...testData, ...handingOff };
    // The agent asks the user to sign in before it can go on.
    const api = opening(
      data,
      readyRuntime(first.session_id, {
        phase: "failed",
        auth_required: true,
        error: { kind: "diagnostic", message: "Authentication required" },
      }),
    );
    const close = vi.fn<typeof api.chatClose>(api.chatClose);
    renderApp(data, "zh", { ...api, chatClose: close });
    await open();
    const resume = await screen.findByRole("button", { name: "接着做" });
    await waitFor(() => expect(resume).toHaveProperty("disabled", false));
    fireEvent.click(resume);
    await screen.findByRole("heading", { name: /需要登录/ });
    fireEvent.click(screen.getByRole("button", { name: moreLabel }));
    fireEvent.click(screen.getByRole("menuitem", { name: "换个 Agent 接着做" }));
    await screen.findByRole("textbox", { name: "编辑上下文" });
    expect(screen.queryByRole("heading", { name: /需要登录/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(await screen.findByRole("heading", { name: /需要登录/ })).toBeTruthy();
    expect(close).not.toHaveBeenCalled();
    expect(api.callsOf("chatOpen")).toEqual([[first.agent, first.session_id]]);
  });

  it("keeps the context draft when reviewing, editing again, or cancelling the handoff", async () => {
    const data: FakeData = { ...testData, ...handingOff };
    const api = createFakeApi(data);
    const discard = vi.fn<typeof api.chatDiscardHandoff>(api.chatDiscardHandoff);
    const start = vi.fn<typeof api.chatStartHandoff>(api.chatStartHandoff);
    renderApp(data, "zh", { ...api, chatDiscardHandoff: discard, chatStartHandoff: start });
    await open();
    fireEvent.click(await screen.findByRole("button", { name: moreLabel }));
    fireEvent.click(screen.getByRole("menuitem", { name: "换个 Agent 接着做" }));
    const input = await screen.findByRole<HTMLTextAreaElement>("textbox", { name: "编辑上下文" });
    await waitFor(() => expect(input.disabled).toBe(false));
    const draft = input.value;
    expect(draft).toContain("登录页在 Safari 上白屏");
    expect(screen.queryByRole("button", { name: moreLabel })).toBeNull();
    expect(screen.queryByRole("button", { name: "接着做" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "脱敏并预览" }));
    await screen.findByRole("heading", { name: "确认最终发送内容" });
    fireEvent.click(screen.getByRole("button", { name: "返回编辑" }));
    expect(screen.getByRole<HTMLTextAreaElement>("textbox", { name: "编辑上下文" }).value).toBe(draft);
    await waitFor(() => expect(discard.mock.calls).toEqual([["handoff-1"]]));
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(await screen.findByRole("button", { name: moreLabel })).toBeTruthy();
    expect(screen.queryByRole("region", { name: "检查将发送的上下文" })).toBeNull();
    expect(start).not.toHaveBeenCalled();
  });

  it("offers only the agents the build can chat with, suggesting another agent first", async () => {
    const switchAgent = async () => {
      await open();
      fireEvent.click(await screen.findByRole("button", { name: moreLabel }));
      fireEvent.click(screen.getByRole("menuitem", { name: "换个 Agent 接着做" }));
      const select = await screen.findByRole<HTMLSelectElement>("combobox", { name: "目标 Agent" });
      await waitFor(() => expect(select.options.length).toBeGreaterThan(0));
      return { value: select.value, options: [...select.options].map((option) => option.text) };
    };
    renderApp(testData, "zh", createFakeApi({ ...testData, ...handingOff }));
    expect(await switchAgent()).toEqual({ value: "codex", options: ["Claude Code", "Codex"] });
    cleanup();

    const claudeOnly = { ...testData, agents: testData.agents.filter((agent) => agent.id !== "codex") };
    renderApp(claudeOnly, "zh", createFakeApi({ ...claudeOnly, ...handingOff }));
    expect(await switchAgent()).toEqual({ value: "claude-code", options: ["Claude Code"] });
  });

  it("says why the target agent is unavailable while Catch cannot confirm its work stopped", async () => {
    // As the shell reports it: the code alone, with no reason text of its own.
    const capabilities = testData.agents.map(({ id }) => ({
      agent: id,
      available: false,
      reason: null,
      setup_issue: null,
      shutdown: "unconfirmed" as const,
    }));
    const data: FakeData = { ...testData, ...handingOff, capabilities };
    renderApp(data, "zh", createFakeApi(data));
    await open();
    fireEvent.click(await screen.findByRole("button", { name: moreLabel }));
    fireEvent.click(screen.getByRole("menuitem", { name: "换个 Agent 接着做" }));
    const handoff = await screen.findByRole("region", { name: "检查将发送的上下文" });
    expect(await within(handoff).findByText(/^未能确认后台已退出，尚未安装更新。/)).toBeTruthy();
    expect(within(handoff).queryByText("目标 Agent 不可用")).toBeNull();
  });

  it("says a failed handoff could not finish, with the system's words behind 「详情」", async () => {
    const data: FakeData = { ...testData, ...handingOff };
    const chatPrepareHandoff = () =>
      Promise.reject({ kind: "failed", message: "spawn EACCES", retryable: true });
    renderApp(data, "zh", createFakeApi(data, { chatPrepareHandoff }));
    await open();
    fireEvent.click(await screen.findByRole("button", { name: moreLabel }));
    fireEvent.click(screen.getByRole("menuitem", { name: "换个 Agent 接着做" }));
    const input = await screen.findByRole<HTMLTextAreaElement>("textbox", { name: "编辑上下文" });
    await waitFor(() => expect(input.disabled).toBe(false));
    fireEvent.click(screen.getByRole("button", { name: "脱敏并预览" }));
    const handoff = screen.getByRole("region", { name: "检查将发送的上下文" });
    expect(sentenceText(await within(handoff).findByRole("alert"))).toBe("这次操作未能完成。请重试。");
    expectTechnicalDetails("spawn EACCES", handoff);
  });

  it("keeps closing the live connection available without a duplicate resume action", async () => {
    const data: FakeData = { ...testData, ...handingOff };
    const live = readyRuntime(first.session_id);
    // Closing ends the connection: the conversation has none open again.
    const api = afterWrite(opening(data, live), "chatClose", () => {
      data.runtimes = [];
    });
    const close = vi.fn<typeof api.chatClose>(api.chatClose);
    renderApp(data, "zh", { ...api, chatClose: close });
    await open();
    const resume = await screen.findByRole("button", { name: "接着做" });
    await waitFor(() => expect(resume).toHaveProperty("disabled", false));
    fireEvent.click(resume);
    await screen.findByRole("textbox", { name: "给 Agent 的消息" });
    expect(screen.queryByRole("button", { name: "接着做" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: moreLabel }));
    fireEvent.click(screen.getByRole("menuitem", { name: "关闭连接" }));
    await waitFor(() => expect(close.mock.calls).toEqual([[live.runtime_id]]));
    expect(await screen.findByRole("button", { name: "接着做" })).toBeTruthy();
  });
});
