import { QueryClient } from "@tanstack/react-query";
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { CliUpdateRecovery } from "../src/features/projects/conversation/CliUpdateRecovery";
import { chatKeys } from "../src/queries/chat";
import { CliInstallRecovery } from "../src/widgets/CliInstallRecovery";
import { testData } from "./fixture";
import { createFakeApi, type FakeData } from "./support/fakeApi";
import { renderWithProviders } from "./support/renderWithProviders";

afterEach(cleanup);

const updatePlan = {
  blocked: null,
  automatic: true,
  reason: null,
  commands: [{ method: "native" as const, command: "codex update" }],
  plan_id: "reviewed-update",
};
const installPlan = {
  blocked: null,
  action: "update" as const,
  publisher: "OpenAI",
  source: null,
  location: "/Users/test/.local/bin/codex",
  phase: null,
  operation: null,
  detail: null,
  plan_id: "reviewed-install-update",
};

it.each([
  { trigger: "login", installs: [false, true], authReads: 0, afterAuth: null, reconnects: 1, feedback: null },
  { trigger: "check", installs: [false], authReads: 1, afterAuth: null, reconnects: 1, feedback: null },
  { trigger: "focus", installs: [false], authReads: 1, afterAuth: null, reconnects: 1, feedback: null },
  {
    trigger: "check",
    installs: [false],
    authReads: 1,
    afterAuth: "updating",
    reconnects: 0,
    feedback: "另一个 CLI 维护操作正在进行，完成后请重新检查。",
  },
  {
    trigger: "check",
    installs: [false],
    authReads: 1,
    afterAuth: "verifying",
    reconnects: 0,
    feedback: "正在检查 CLI 是否可用…",
  },
  {
    trigger: "check",
    installs: [false],
    authReads: 1,
    afterAuth: "unconfirmed",
    reconnects: 0,
    feedback: "CLI 操作已暂停",
  },
] as const)(
  "rechecks inline authentication through $trigger with final context $afterAuth",
  async ({ trigger, installs, authReads, afterAuth, reconnects, feedback }) => {
    const data: FakeData = {
      ...testData,
      cliInstallPlan: { ...installPlan, action: "install" },
      cliInstallResult: () => {
        data.cliInstallPlan = { ...installPlan, action: "ready", blocked: "active_chats" };
        return { failure: null, authentication: "required", detail: null };
      },
    };
    let focus = () => {};
    const authenticated = { failure: null, authentication: "authenticated", detail: null } as const;
    const api = createFakeApi(data, {
      chatCliAuthStatus: async () => {
        if (afterAuth) {
          let refreshes = 0;
          data.cliInstallPlan = () => {
            if (!refreshes++) return { ...installPlan, action: "ready", blocked: "active_chats" };
            if (afterAuth === "unconfirmed") throw { kind: "shutdown", reason: "unconfirmed" };
            return {
              ...installPlan,
              action: "ready",
              blocked: afterAuth === "updating" ? "updating" : null,
              phase: afterAuth === "verifying" ? "verifying" : null,
              operation: afterAuth === "verifying" ? "another-operation" : null,
            };
          };
        }
        return authenticated;
      },
      onWindowFocused: async (listener) => {
        focus = listener;
        return () => {};
      },
    });
    const onReady = vi.fn<() => Promise<void>>(async () => {});
    renderWithProviders(<CliInstallRecovery agent="codex" onReady={onReady} conversation />, {
      api,
      client: new QueryClient({ defaultOptions: { queries: { retry: false } } }),
    });
    fireEvent.click(await screen.findByRole("button", { name: "安装 Codex CLI" }));
    await screen.findByRole("button", { name: "登录 Codex" });
    data.cliInstallResult = authenticated;
    if (trigger === "focus") act(() => focus());
    else
      fireEvent.click(
        screen.getByRole("button", { name: trigger === "login" ? "登录 Codex" : "我已登录，重新检查" }),
      );
    if (feedback) await screen.findByText(feedback);
    await waitFor(() => expect(onReady).toHaveBeenCalledTimes(reconnects));
    expect(api.callsOf("chatCliAuthStatus")).toHaveLength(authReads);
    expect(api.callsOf("chatInstallCli")).toEqual(installs.map((signIn) => ["codex", signIn]));
    expect(api.callsOf("chatUpdateCli")).toEqual([]);
    expect(api.callsOf("chatPrompt")).toEqual([]);
  },
);

it.each([
  {
    context: "busy",
    failure: "busy",
    authentication: null,
    blocked: "updating",
    phase: null,
    action: "ready",
  },
  {
    context: "updating",
    failure: null,
    authentication: "authenticated",
    blocked: "updating",
    phase: null,
    action: "ready",
  },
  {
    context: "verifying",
    failure: null,
    authentication: "authenticated",
    blocked: null,
    phase: "verifying",
    action: "ready",
  },
  {
    context: "non-ready",
    failure: null,
    authentication: "authenticated",
    blocked: null,
    phase: null,
    action: "update",
  },
  {
    context: "reconnect-failed",
    failure: null,
    authentication: "authenticated",
    blocked: "active_chats",
    phase: null,
    action: "ready",
  },
] as const)("retains inline authentication recovery after $context postpones a check", async (context) => {
  const ready = { ...installPlan, action: "ready" as const, blocked: "active_chats" as const };
  const data: FakeData = {
    ...testData,
    cliInstallPlan: { ...installPlan, action: "install" },
    cliInstallResult: () => {
      data.cliInstallPlan = ready;
      return { failure: null, authentication: "required", detail: null };
    },
  };
  let authReads = 0;
  let focus = () => {};
  const api = createFakeApi(data, {
    chatCliAuthStatus: async () => {
      if (!authReads++) {
        data.cliInstallPlan = {
          ...installPlan,
          action: context.action,
          blocked: context.blocked,
          phase: context.phase,
          operation: context.phase ? "another-operation" : null,
        };
        return { failure: context.failure, authentication: context.authentication, detail: null };
      }
      return { failure: null, authentication: "authenticated", detail: null };
    },
    onWindowFocused: async (listener) => {
      focus = listener;
      return () => {};
    },
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const firstReconnect = context.context === "reconnect-failed" ? 1 : 0;
  const onReady = vi.fn<() => Promise<void>>(async () => {
    if (firstReconnect && onReady.mock.calls.length === 1) throw new Error("reconnect unavailable");
  });
  renderWithProviders(
    <CliInstallRecovery agent="codex" onReady={onReady} conversation={context.context !== "updating"} />,
    { api, client },
  );
  fireEvent.click(await screen.findByRole("button", { name: "安装 Codex CLI" }));
  const check = await screen.findByRole("button", { name: "我已登录，重新检查" });
  await act(async () => {
    fireEvent.click(check);
  });
  await waitFor(() => expect(api.callsOf("chatCliAuthStatus")).toHaveLength(1));
  await waitFor(() => expect(api.callsOf("chatCliInstallPlan").length).toBeGreaterThanOrEqual(3));
  if (context.phase) await screen.findByText("正在检查 CLI 是否可用…");
  expect(onReady).toHaveBeenCalledTimes(firstReconnect);
  data.cliInstallPlan = ready;
  act(() => client.setQueryData(chatKeys.cliInstall("codex"), ready));
  await waitFor(() => expect(screen.getByRole("status").getAttribute("aria-busy")).toBeNull());
  const retry = await screen.findByRole("button", { name: "重新检查" });
  await waitFor(() => expect(retry.getAttribute("aria-disabled")).not.toBe("true"));
  if (context.context === "updating") act(() => focus());
  else fireEvent.click(retry);
  await waitFor(() => expect(api.callsOf("chatCliAuthStatus")).toHaveLength(2));
  await waitFor(() => expect(onReady).toHaveBeenCalledTimes(firstReconnect + 1));
  expect(api.callsOf("chatInstallCli")).toEqual([["codex", false]]);
  expect(api.callsOf("chatUpdateCli")).toEqual([]);
  expect(api.callsOf("chatPrompt")).toEqual([]);
});

for (const blocked of ["active_chats", "updating"] as const) {
  it(`does not restart setup when a public ready plan is blocked by ${blocked}`, async () => {
    const api = createFakeApi({
      ...testData,
      cliInstallPlan: { ...installPlan, action: "ready", blocked },
    });
    const onReady = vi.fn<() => Promise<void>>(async () => {});
    renderWithProviders(<CliInstallRecovery agent="codex" onReady={onReady} />, { api });
    expect(await screen.findByRole("heading", { name: "需要安装 Codex CLI" })).toBeTruthy();
    fireEvent.click(await screen.findByRole("button", { name: "重新检查" }));
    await waitFor(() => expect(api.callsOf("chatCliInstallPlan")).toHaveLength(2));
    expect(api.callsOf("chatInstallCli")).toEqual([]);
    expect(onReady).not.toHaveBeenCalled();
  });
  it(`does not reconnect an authenticated setup result when its refreshed plan is ${blocked}`, async () => {
    const data: FakeData = {
      ...testData,
      cliInstallPlan: { ...installPlan, action: "install" },
      cliInstallResult: () => {
        data.cliInstallPlan = { ...installPlan, action: "ready", blocked };
        return { failure: null, authentication: "authenticated", detail: null };
      },
    };
    const api = createFakeApi(data);
    const onReady = vi.fn<() => Promise<void>>(async () => {});
    renderWithProviders(<CliInstallRecovery agent="codex" onReady={onReady} />, { api });
    fireEvent.click(await screen.findByRole("button", { name: "安装 Codex CLI" }));
    await waitFor(() => expect(api.callsOf("chatCliInstallPlan")).toHaveLength(2));
    expect(onReady).not.toHaveBeenCalled();
  });
  it.each([installPlan.plan_id, null])(
    `keeps ${blocked} separate from public install facts with plan %s`,
    async (plan_id) => {
      const api = createFakeApi({ ...testData, cliInstallPlan: { ...installPlan, blocked, plan_id } });
      const onReady = vi.fn<() => Promise<void>>(async () => {});
      renderWithProviders(<CliInstallRecovery agent="codex" onReady={onReady} />, { api });
      expect(
        await screen.findByText(
          blocked === "updating"
            ? "另一个 CLI 维护操作正在进行，完成后请重新检查。"
            : "请先关闭这个 Agent 的运行中对话，再安装。",
        ),
      ).toBeTruthy();
      expect(screen.queryByText("没能确认可更新的 CLI。请重新检查，或按原安装方式手动更新。")).toBeNull();
      expect(screen.queryByRole("button", { name: "更新并继续" })).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "重新检查" }));
      await waitFor(() => expect(api.callsOf("chatCliInstallPlan")).toHaveLength(2));
      expect(api.callsOf("chatUpdateCli")).toEqual([]);
      expect(api.callsOf("chatInstallCli")).toEqual([]);
      expect(onReady).not.toHaveBeenCalled();
    },
  );
}

it("passes the reviewed conversation plan and waits for a new click after it changes", async () => {
  const data: FakeData = { ...testData, cliUpdatePlan: updatePlan };
  data.cliUpdateResult = () => {
    data.cliUpdatePlan = { ...updatePlan, plan_id: "replacement-update" };
    return { failure: "plan_changed", detail: null };
  };
  const api = createFakeApi(data);
  const onReady = vi.fn<() => Promise<void>>(async () => {});
  renderWithProviders(<CliUpdateRecovery agent="codex" onReady={onReady} />, { api });
  fireEvent.click(await screen.findByRole("button", { name: "更新并继续" }));
  await screen.findByRole("alert");
  await waitFor(() => expect(api.callsOf("chatCliUpdatePlan")).toHaveLength(2));
  expect(api.callsOf("chatUpdateCli")).toEqual([["codex", "reviewed-update"]]);
  expect(onReady).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "更新并继续" }));
  await waitFor(() => expect(api.callsOf("chatUpdateCli")).toHaveLength(2));
  expect(api.callsOf("chatUpdateCli")[1]).toEqual(["codex", "replacement-update"]);
});

it("passes the installation card's plan and does not continue setup after a changed plan", async () => {
  const data: FakeData = { ...testData, cliInstallPlan: installPlan };
  data.cliUpdateResult = () => {
    data.cliInstallPlan = { ...installPlan, plan_id: "replacement-install-update" };
    return { failure: "plan_changed", detail: null };
  };
  const api = createFakeApi(data);
  const onReady = vi.fn<() => Promise<void>>(async () => {});
  renderWithProviders(<CliInstallRecovery agent="codex" onReady={onReady} />, { api });
  fireEvent.click(await screen.findByRole("button", { name: "更新并继续" }));
  expect((await screen.findByRole("alert")).textContent).toContain("状态已变化");
  await waitFor(() => expect(api.callsOf("chatCliInstallPlan")).toHaveLength(2));
  expect(api.callsOf("chatUpdateCli")).toEqual([["codex", "reviewed-install-update"]]);
  expect(api.callsOf("chatInstallCli")).toEqual([]);
  expect(onReady).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "更新并继续" }));
  await waitFor(() => expect(api.callsOf("chatUpdateCli")).toHaveLength(2));
  expect(api.callsOf("chatUpdateCli")[1]).toEqual(["codex", "replacement-install-update"]);
});

it.each(["conversation", "installation"] as const)(
  "does not execute an unbound %s update plan",
  async (kind) => {
    const api = createFakeApi({
      ...testData,
      cliUpdatePlan: { ...updatePlan, plan_id: null },
      cliInstallPlan: { ...installPlan, plan_id: null },
    });
    const onReady = vi.fn<() => Promise<void>>(async () => {});
    renderWithProviders(
      kind === "conversation" ? (
        <CliUpdateRecovery agent="codex" onReady={onReady} />
      ) : (
        <CliInstallRecovery agent="codex" onReady={onReady} />
      ),
      { api },
    );
    const button = await screen.findByRole("button", { name: "更新并继续" });
    expect(button).toHaveProperty("disabled", true);
    expect(screen.getByText("没能确认可更新的 CLI。请重新检查，或按原安装方式手动更新。")).toBeTruthy();
    fireEvent.click(button);
    expect(api.callsOf("chatUpdateCli")).toEqual([]);
    expect(api.callsOf("chatInstallCli")).toEqual([]);
  },
);
