import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";

import type { ChatCapability } from "../src/api";
import { readyRuntime, testData } from "./fixture";
import { announcing, renderApp } from "./renderApp";
import { afterWrite } from "./support/engine-answers";
import { createFakeApi, type FakeData } from "./support/fakeApi";
import { expectTechnicalDetails } from "./support/technicalDetails";

afterEach(cleanup);
const first = testData.sessions[0]!;
const command = "'/node/bin/npm' 'install' '--global' '--prefix' '/node' 'example@latest'";
const old: ChatCapability = {
  agent: first.agent,
  available: false,
  reason: null,
  setup_issue: "old_cli",
  setup_failure: { code: "old_cli", agent: "Claude Code", version: "1.0.0", minimum: "2.0.0" },
  shutdown: null,
};
const available: ChatCapability = {
  agent: first.agent,
  available: true,
  reason: null,
  setup_issue: null,
  shutdown: null,
};
const open = async () => fireEvent.click(await screen.findByRole("button", { name: /^登录页在 Safari/ }));

function setup(extra: Partial<FakeData> = {}) {
  const data: FakeData = {
    ...testData,
    cliUpdatePlan: {
      blocked: null,
      automatic: true,
      reason: null,
      commands: [{ method: "npm", command }],
      plan_id: "update-plan",
    },
    cliUpdateResult: { failure: null, detail: null },
    capabilities: [old],
    ...extra,
  };
  const api = afterWrite(createFakeApi(data), "chatOpen", () => {
    data.runtimes = [readyRuntime(first.session_id)];
  });
  return { data, api };
}

it("offers an in-app update instead of sending the user to a website", async () => {
  const { data, api } = setup();
  renderApp(data, "zh", api);
  await open();
  expect(await screen.findByRole("button", { name: "更新并继续" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "查看更新步骤" })).toBeNull();
  expect(screen.queryByText(command)).toBeNull();
  expect(api.callsOf("openExternalUrl")).toEqual([]);
});

it("keeps each Homebrew channel's copy state attached to its command after a refreshed plan reorders them", async () => {
  const stable = "brew upgrade --cask claude-code";
  const latest = "brew upgrade --cask claude-code@latest";
  const commands = [stable, latest].map((text) => ({ method: "homebrew" as const, command: text }));
  const { data, api } = setup({
    cliUpdatePlan: {
      blocked: null,
      automatic: false,
      reason: "unknown_installation",
      commands,
      plan_id: null,
    },
  });
  let focus!: () => void;
  renderApp(data, "zh", {
    ...api,
    onWindowFocused: async (callback) => {
      focus = callback;
      return () => {};
    },
  });
  await open();
  fireEvent.click(await screen.findByRole("button", { name: "查看手动更新步骤" }));
  const row = (text: string) => within(screen.getByText(text).closest(".cli-update-command") as HTMLElement);
  fireEvent.click((await screen.findByText(stable)).parentElement!.querySelector("button")!);
  await waitFor(() =>
    expect(row(stable).getByRole("button", { name: "复制 Homebrew 更新命令" }).textContent).toBe("已复制"),
  );
  data.cliUpdatePlan = {
    blocked: null,
    automatic: false,
    plan_id: null,
    reason: "unknown_installation",
    commands: [...commands].reverse(),
  };
  await act(async () => focus());
  await waitFor(() => expect(document.querySelector(".cli-update-command code")?.textContent).toBe(latest));
  expect(row(stable).getByRole("button", { name: "复制 Homebrew 更新命令" }).textContent).toBe("已复制");
  expect(row(latest).getByRole("button", { name: "复制 Homebrew 更新命令" }).textContent).toBe("");
  expect(api.callsOf("copyText")).toEqual([[stable]]);
});

async function checkFromMenu() {
  fireEvent.click(screen.getByRole("button", { name: "换个 Agent 接着做或复制上下文" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "检查 Claude Code CLI 更新" }));
}

it("only updates after confirmation, reports the verified version and never resumes from the menu", async () => {
  const { data, api } = setup({
    capabilities: [available],
    cliUpdatePlan: {
      blocked: null,
      automatic: true,
      plan_id: "update-plan",
      reason: null,
      check: { current: "2.1.330", latest: "2.1.332", available: true },
      commands: [{ method: "native", command: "claude update" }],
    },
    cliUpdateResult: { failure: null, detail: null, version: "2.1.333" },
  });
  renderApp(data, "zh", api);
  await open();
  expect(api.callsOf("chatCheckCliUpdate")).toEqual([]);
  await checkFromMenu();
  await screen.findByRole("heading", { name: "Claude Code CLI 有新版本" });
  expect(screen.getByText("2.1.330 → 2.1.332")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "更新并继续" })).toBeNull();
  expect(api.callsOf("chatUpdateCli")).toEqual([]);
  fireEvent.click(screen.getByRole("button", { name: "更新 Claude Code CLI" }));
  await screen.findByText("Claude Code CLI 已更新至 2.1.333");
  expect(api.callsOf("chatUpdateCli")).toEqual([[first.agent, "update-plan"]]);
  expect(api.callsOf("chatOpen")).toEqual([]);
  expect(api.callsOf("chatPrompt")).toEqual([]);
  fireEvent.click(within(document.querySelector(".cli-release-result") as HTMLElement).getByRole("button"));
  data.cliUpdatePlan = {
    blocked: null,
    automatic: true,
    plan_id: null,
    reason: null,
    commands: [],
    check: { current: "2.1.333", latest: "2.1.333", available: false },
  };
  await checkFromMenu();
  await screen.findByText("Claude Code CLI 已是最新版本");
  expect(screen.getByText("当前版本 2.1.333")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "更新 Claude Code CLI" })).toBeNull();
  expect(api.callsOf("chatCheckCliUpdate")).toHaveLength(2);
  expect(api.callsOf("chatUpdateCli")).toHaveLength(1);
  expect(api.callsOf("chatOpen")).toEqual([]);
});

it("does not infer latest from compatibility or reconnect on focus after an inconclusive check", async () => {
  const { data, api } = setup({ capabilities: [available] });
  let focus!: () => void;
  renderApp(data, "zh", {
    ...api,
    onWindowFocused: async (callback) => {
      focus = callback;
      return () => {};
    },
  });
  await open();
  await checkFromMenu();
  await screen.findByText(/无法确认最新版本/);
  if (focus) await act(async () => focus());
  expect(screen.queryByText(/已是最新版本/)).toBeNull();
  expect(screen.queryByRole("button", { name: "更新 Claude Code CLI" })).toBeNull();
  expect(api.callsOf("chatCheckCliUpdate")).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "手动更新" }));
  await screen.findByText(command);
  let finish!: () => void;
  const checking = new Promise<void>((resolve) => {
    finish = resolve;
  });
  data.cliUpdatePlan = async () => {
    await checking;
    return {
      automatic: true,
      blocked: null,
      reason: null,
      commands: [],
      plan_id: null,
      check: { current: "2.1.333", latest: "2.1.333", available: false },
    };
  };
  const retry = screen.getByRole("button", { name: "重新检查" });
  fireEvent.click(retry);
  await waitFor(() => expect(api.callsOf("chatCheckCliUpdate")).toHaveLength(2));
  expect(retry.getAttribute("aria-busy")).toBe("true");
  expect(screen.getByText(command)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "更新 Claude Code CLI" })).toBeNull();
  await act(async () => finish());
  await screen.findByText("Claude Code CLI 已是最新版本");
  expect(screen.queryByText(command)).toBeNull();
  expect(api.callsOf("chatOpen")).toEqual([]);
  expect(api.callsOf("chatUpdateCli")).toEqual([]);
});

it("recovers an old CLI discovered on reconnect with cached available capabilities and keeps the draft", async () => {
  let outdated = false;
  const { data, api } = setup({
    capabilities: [available],
    cliUpdateResult: () => {
      outdated = false;
      return { failure: null, detail: null };
    },
  });
  const closing = afterWrite(api, "chatClose", () => {
    data.runtimes = [];
  });
  renderApp(data, "zh", {
    ...closing,
    chatOpen: async (agent, session) => {
      if (outdated) throw { kind: "chat_setup", reason: old.setup_failure };
      return closing.chatOpen(agent, session);
    },
  });
  await open();
  fireEvent.click(await screen.findByRole("button", { name: "接着做" }));
  const input = await screen.findByRole("textbox", { name: "给 Agent 的消息" });
  fireEvent.change(input, { target: { value: "未发送的草稿" } });
  outdated = true;
  fireEvent.click(screen.getByRole("button", { name: "换个 Agent 接着做或复制上下文" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "关闭连接" }));
  const resume = await screen.findByRole("button", { name: "接着做" });
  await waitFor(() => expect(resume).toHaveProperty("disabled", false));
  fireEvent.click(resume);
  const update = await screen.findByRole("button", { name: "更新并继续" });
  expect(screen.queryByText("打不开原来的对话")).toBeNull();
  expect(resume).toHaveProperty("disabled", true);
  fireEvent.click(update);
  const restored = await screen.findByRole("textbox", { name: "给 Agent 的消息" });
  await waitFor(() => expect(restored).toHaveProperty("disabled", false));
  expect(restored).toHaveProperty("value", "未发送的草稿");
  expect(screen.queryByText("打不开原来的对话")).toBeNull();
  expect(api.callsOf("chatUpdateCli")).toEqual([[first.agent, "update-plan"]]);
  expect(api.callsOf("chatPrompt")).toEqual([]);
});

it("keeps archive recovery available when the source disappears after an old CLI failure", async () => {
  const { data } = setup({ capabilities: [available] });
  const api = createFakeApi(data, {
    chatOpen: async () => {
      throw { kind: "chat_setup", reason: old.setup_failure };
    },
  });
  const events = announcing(api);
  renderApp(data, "zh", events.api);
  await open();
  fireEvent.click(await screen.findByRole("button", { name: "接着做" }));
  await screen.findByRole("button", { name: "更新并继续" });
  data.histories = [
    {
      agent: first.agent,
      session_id: first.session_id,
      cwd: first.cwd,
      source_available: false,
      entries: [],
      notice: null,
    },
  ];
  await act(async () => events.announce({ data: true }));
  await screen.findByText("仅保留归档");
  expect(await screen.findByRole("button", { name: "用这段上下文新开对话" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "接着做" })).toHaveProperty("disabled", false);
  expect(screen.queryByRole("button", { name: "更新并继续" })).toBeNull();
  expect(screen.queryByRole("button", { name: "重新连接" })).toBeNull();
  expect(api.callsOf("chatUpdateCli")).toEqual([]);
  expect(api.callsOf("chatPrompt")).toEqual([]);
});

it("guards repeated clicks, rechecks after updating, and reconnects without sending a prompt", async () => {
  let finish!: () => void;
  const { data, api } = setup({
    cliUpdateResult: () =>
      new Promise((resolve) => {
        finish = () => {
          data.capabilities = [available];
          resolve({ failure: null, detail: null });
        };
      }),
  });
  renderApp(data, "zh", api);
  await open();
  const update = await screen.findByRole("button", { name: "更新并继续" });
  fireEvent.click(update);
  fireEvent.click(update);
  expect(update.getAttribute("aria-busy")).toBe("true");
  expect(api.callsOf("chatUpdateCli")).toEqual([[first.agent, "update-plan"]]);
  expect(await screen.findByText("正在更新，完成后将自动检查版本…")).toBeTruthy();
  const before = api.callsOf("chatCapabilities").length;
  await act(async () => finish());
  await screen.findByRole("textbox", { name: "给 Agent 的消息" });
  expect(api.callsOf("chatCapabilities").length).toBeGreaterThan(before);
  expect(api.callsOf("chatOpen")).toEqual([[first.agent, first.session_id]]);
  expect(api.callsOf("chatPrompt")).toEqual([]);
  expect(api.callsOf("openExternalUrl")).toEqual([]);
});

it("keeps manual commands collapsed after a failed update until requested", async () => {
  const { data, api } = setup({
    cliUpdateResult: { failure: "failed", detail: "EACCES: permission denied" },
  });
  renderApp(data, "zh", api);
  await open();
  fireEvent.click(await screen.findByRole("button", { name: "更新并继续" }));
  await screen.findByText(/更新未完成/);
  expect(screen.queryByText(command)).toBeNull();
  expect(screen.queryByRole("button", { name: "检查并继续" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "手动更新" }));
  expect(await screen.findByText(command)).toBeTruthy();
  expectTechnicalDetails("EACCES: permission denied");
  const copy = screen.getByRole("button", { name: "复制 npm 更新命令" });
  expect(copy.getAttribute("data-variant")).toBe("ghost");
  fireEvent.click(copy);
  await waitFor(() => expect(api.callsOf("copyText")).toEqual([[command]]));
  expect(api.callsOf("chatOpen")).toEqual([]);
});

it("reveals unknown-installation commands only on request and still checks automatically on return", async () => {
  const { data, api } = setup({
    cliUpdatePlan: {
      blocked: null,
      automatic: false,
      plan_id: null,
      reason: "unknown_installation",
      commands: [{ method: "npm", command }],
    },
  });
  let focus!: () => void;
  renderApp(data, "zh", {
    ...api,
    onWindowFocused: async (callback) => {
      focus = callback;
      return () => {};
    },
  });
  await open();
  const reveal = await screen.findByRole("button", { name: "查看手动更新步骤" });
  expect(reveal.getAttribute("data-variant")).toBe("primary");
  expect(reveal.getAttribute("aria-expanded")).toBe("false");
  expect(screen.queryByText(command)).toBeNull();
  expect(screen.queryByRole("button", { name: "检查并继续" })).toBeNull();
  expect(screen.queryByRole("button", { name: "更新并继续" })).toBeNull();
  fireEvent.click(reveal);
  expect(await screen.findByText(command)).toBeTruthy();
  expect(screen.getByRole("button", { name: "检查并继续" }).getAttribute("data-variant")).toBe("primary");
  const collapse = screen.getByRole("button", { name: "收起手动更新步骤" });
  expect(collapse.getAttribute("aria-expanded")).toBe("true");
  fireEvent.click(collapse);
  expect(screen.queryByText(command)).toBeNull();
  expect(api.callsOf("chatUpdateCli")).toEqual([]);
  expect(api.callsOf("chatOpen")).toEqual([]);
  data.capabilities = [available];
  await act(async () => focus());
  await screen.findByRole("textbox", { name: "给 Agent 的消息" });
  expect(api.callsOf("chatUpdateCli")).toEqual([]);
  expect(api.callsOf("chatOpen")).toEqual([[first.agent, first.session_id]]);
});

it("does not reconnect when the user leaves while the update is running", async () => {
  let finish!: () => void;
  const { data, api } = setup({
    cliUpdateResult: () =>
      new Promise((resolve) => {
        finish = () => {
          data.capabilities = [available];
          resolve({ failure: null, detail: null });
        };
      }),
  });
  renderApp(data, "zh", api);
  await open();
  fireEvent.click(await screen.findByRole("button", { name: "更新并继续" }));
  cleanup();
  await act(async () => finish());
  expect(api.callsOf("chatOpen")).toEqual([]);
});

it("keeps a failed verification in recovery and never opens the conversation", async () => {
  const { data, api } = setup({
    cliUpdateResult: { failure: "verification_failed", detail: "old version remains" },
  });
  renderApp(data, "zh", api);
  await open();
  fireEvent.click(await screen.findByRole("button", { name: "更新并继续" }));
  expect(await screen.findByText(/更新命令已结束，但当前版本仍无法用于对话/)).toBeTruthy();
  expect(api.callsOf("chatOpen")).toEqual([]);
});

it("keeps installation checks from racing the package manager when the window becomes visible", async () => {
  const { focusManager } = await import("@tanstack/react-query");
  let finish!: () => void;
  const { data, api } = setup({
    cliUpdateResult: () =>
      new Promise((resolve) => {
        finish = () => resolve({ failure: "failed", detail: "test update finished" });
      }),
  });
  renderApp(data, "zh", api);
  await open();
  fireEvent.click(await screen.findByRole("button", { name: "更新并继续" }));
  const before = api.callsOf("chatCapabilities").length;
  const plansBefore = api.callsOf("chatCliUpdatePlan").length;
  await act(async () => {
    focusManager.setFocused(false);
    focusManager.setFocused(true);
  });
  expect(api.callsOf("chatCapabilities").length).toBe(before);
  expect(api.callsOf("chatCliUpdatePlan").length).toBe(plansBefore);
  await act(async () => finish());
  focusManager.setFocused(undefined);
});

it("asks to retry a connecting conversation without asking to close nonexistent chats", async () => {
  const { data, api } = setup({ cliUpdateResult: { failure: "starting", detail: null } });
  renderApp(data, "zh", api);
  await open();
  fireEvent.click(await screen.findByRole("button", { name: "更新并继续" }));
  expect(await screen.findByText("有对话正在连接，请稍后重试更新。")).toBeTruthy();
  expect(screen.queryByText("请先关闭这个 Agent 在 Catch 中已连接的对话，再重试更新。")).toBeNull();
  expect(api.callsOf("chatOpen")).toEqual([]);
});

for (const blocked of ["active_chats", "updating"] as const) {
  it(`keeps rechecking directly accessible while ${blocked} temporarily blocks updates`, async () => {
    const { data, api } = setup({
      cliUpdatePlan: {
        blocked,
        automatic: true,
        reason: null,
        commands: [{ method: "npm", command }],
        plan_id: "reviewed-blocked-plan",
      },
    });
    renderApp(data, "zh", api);
    await open();
    const check = await screen.findByRole("button", { name: "检查并继续" });
    expect(check.getAttribute("data-variant")).toBe("primary");
    expect(screen.getByRole("button", { name: "手动更新" }).getAttribute("data-variant")).toBe("ghost");
    expect(screen.queryByText(command)).toBeNull();
    expect(
      screen.getByText(
        blocked === "active_chats"
          ? "请先关闭这个 Agent 在 Catch 中已连接的对话，再重试更新。"
          : "另一个更新正在进行。完成后可重新检查。",
      ),
    ).toBeTruthy();
    const reads = api.callsOf("chatCliUpdatePlan").length;
    const capabilities = api.callsOf("chatCapabilities").length;
    await act(async () => fireEvent.click(check));
    await waitFor(() => expect(api.callsOf("chatCliUpdatePlan").length).toBeGreaterThan(reads));
    await waitFor(() => expect(check.getAttribute("aria-busy")).toBeNull());
    expect(api.callsOf("chatCapabilities")).toHaveLength(capabilities);
    expect(screen.queryByRole("button", { name: "更新并继续" })).toBeNull();
    expect(api.callsOf("chatUpdateCli")).toEqual([]);
    expect(api.callsOf("chatOpen")).toEqual([]);
    data.cliUpdatePlan = {
      blocked: null,
      automatic: true,
      reason: null,
      commands: [{ method: "npm", command }],
      plan_id: "update-plan",
    };
    fireEvent.click(check);
    expect(await screen.findByRole("button", { name: "更新并继续" })).toBeTruthy();
    expect(screen.queryByText(command)).toBeNull();
    expect(api.callsOf("chatUpdateCli")).toEqual([]);
    expect(api.callsOf("chatOpen")).toEqual([]);
  });
}
