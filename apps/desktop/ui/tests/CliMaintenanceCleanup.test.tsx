import { QueryClient } from "@tanstack/react-query";
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { CliUpdateRecovery } from "../src/features/projects/conversation/CliUpdateRecovery";
import { LoginRecovery } from "../src/features/projects/conversation/LoginRecovery";
import { CliInstallRecovery } from "../src/widgets/CliInstallRecovery";
import { CliSetupRecovery } from "../src/widgets/CliSetupRecovery";
import { SourceInstallOptions } from "../src/widgets/SourceInstallOptions";
import { testData } from "./fixture";
import { createFakeApi, type FakeData } from "./support/fakeApi";
import { renderWithProviders } from "./support/renderWithProviders";

afterEach(cleanup);

const unconfirmed = { kind: "shutdown", reason: "unconfirmed" } as const;
const installPlan = {
  blocked: null,
  action: "install" as const,
  publisher: "OpenAI",
  source: null,
  location: null,
  phase: null,
  operation: null,
  detail: null,
  plan_id: null,
};

it.each(["setup", "options"] as const)(
  "keeps initial %s queries out of generic retry recovery",
  async (kind) => {
    const api = createFakeApi(
      { ...testData },
      {
        chatCliInstallPlan: async () => {
          throw unconfirmed;
        },
      },
    );
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    renderWithProviders(
      kind === "setup" ? (
        <CliSetupRecovery agent="codex" onReady={async () => {}} fallback={<p>Fallback</p>} />
      ) : (
        <SourceInstallOptions />
      ),
      {
        api,
        client,
      },
    );
    expect((await screen.findByRole("alert")).textContent).toContain("未能确认 CLI 后台进程已退出");
    expect(screen.queryByRole("button", { name: /重试|检查|安装|更新/ })).toBeNull();
  },
);

it.each(["update", "install"] as const)(
  "shows terminal cleanup guidance when the initial %s plan fails without cached data",
  async (kind) => {
    const reject = async () => {
      throw unconfirmed;
    };
    const api = createFakeApi(
      { ...testData },
      {
        chatCliInstallPlan: reject,
        chatCliUpdatePlan: reject,
      },
    );
    renderWithProviders(
      kind === "update" ? (
        <CliUpdateRecovery agent="codex" onReady={async () => {}} />
      ) : (
        <CliInstallRecovery agent="codex" onReady={async () => {}} />
      ),
      { api, client: new QueryClient({ defaultOptions: { queries: { retry: false } } }) },
    );
    expect((await screen.findByRole("alert")).textContent).toContain("未能确认 CLI 后台进程已退出");
    expect(screen.queryByRole("button", { name: /重试|检查|安装|更新/ })).toBeNull();
    expect(api.callsOf("chatInstallCli")).toEqual([]);
    expect(api.callsOf("chatUpdateCli")).toEqual([]);
  },
);

it.each(["authenticated", "manual_login"] as const)(
  "gives unconfirmed cleanup priority over a stale %s login answer",
  async (answer) => {
    const data: FakeData = { ...testData, cliInstallPlan: { ...installPlan, action: "ready" as const } };
    const api = createFakeApi(data, {
      chatInstallCli: async () =>
        answer === "authenticated"
          ? { failure: null, authentication: "authenticated", detail: null }
          : { failure: "manual_login", authentication: null, detail: "Run /login" },
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    renderWithProviders(<LoginRecovery agent="codex" name="Codex" retrying={false} />, { api, client });
    await waitFor(() => expect(api.callsOf("chatCliInstallPlan")).toHaveLength(1));
    fireEvent.click(screen.getByRole("button", { name: "登录 Codex" }));
    await waitFor(() => expect(api.callsOf("chatInstallCli")).toHaveLength(1));
    if (answer === "authenticated") await screen.findByRole("heading", { name: "Codex 已登录" });
    else await screen.findByText(/请在终端中登录/);
    data.cliInstallPlan = () => {
      throw unconfirmed;
    };
    await act(async () => {
      await client.invalidateQueries();
    });
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toContain("未能确认 CLI 后台进程已退出"),
    );
    expect(screen.queryByRole("heading", { name: "Codex 已登录" })).toBeNull();
    expect(screen.queryByText(/请在终端中登录/)).toBeNull();
    expect(screen.queryByText("其他登录方式")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "详情" }));
    expect(await screen.findByText("BACKEND_EXIT_UNCONFIRMED")).toBeTruthy();
    expect(screen.queryByText("Run /login")).toBeNull();
    data.cliInstallPlan = { ...installPlan, action: "ready" };
    await act(async () => {
      await client.invalidateQueries();
    });
    await waitFor(() => expect(screen.queryByRole("heading", { name: "Codex 已登录" })).toBeNull());
    expect(screen.getByRole("heading", { name: "CLI 操作已暂停" })).toBeTruthy();
  },
);

it.each(["update", "install", "login"] as const)(
  "stops %s retries and focus recovery when process exit is unconfirmed",
  async (kind) => {
    let focus = () => {};
    const reject = async () => {
      throw unconfirmed;
    };
    const api = createFakeApi(
      {
        ...testData,
        cliInstallPlan: { ...installPlan, action: kind === "login" ? "ready" : "install" },
        cliUpdatePlan: {
          blocked: null,
          automatic: true,
          commands: [{ method: "native", command: "codex update" }],
          reason: null,
          plan_id: "reviewed-plan",
        },
      },
      {
        chatInstallCli: reject,
        chatUpdateCli: reject,
        onWindowFocused: async (listener) => {
          focus = listener;
          return () => {};
        },
      },
    );
    const ready = vi.fn<() => Promise<void>>(async () => {});
    renderWithProviders(
      kind === "update" ? (
        <CliUpdateRecovery agent="codex" onReady={ready} />
      ) : kind === "login" ? (
        <LoginRecovery agent="codex" name="Codex" retrying={false} onRetry={ready} />
      ) : (
        <CliInstallRecovery agent="codex" onReady={ready} />
      ),
      { api },
    );
    const name = kind === "update" ? "更新并继续" : kind === "login" ? "登录 Codex" : "安装 Codex CLI";
    fireEvent.click(await screen.findByRole("button", { name }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("未能确认 CLI 后台进程已退出");
    expect(alert.textContent).toContain("退出并重新打开 Catch");
    expect(alert.textContent).not.toContain("重试");
    expect(screen.queryByRole("button", { name })).toBeNull();
    focus();
    await waitFor(() => expect(ready).not.toHaveBeenCalled());
    expect(api.callsOf(kind === "update" ? "chatUpdateCli" : "chatInstallCli")).toHaveLength(1);
    expect(api.callsOf("chatCliAuthStatus")).toEqual([]);
    expect(screen.queryByRole("button", { name: /检查/ })).toBeNull();
  },
);

it("does not reconnect after an auth check when its progress refresh reports unconfirmed exit", async () => {
  let reads = 0;
  const api = createFakeApi(
    { ...testData },
    {
      chatCliInstallPlan: async () => {
        if (reads++) throw unconfirmed;
        return { ...installPlan, action: "ready" };
      },
      chatCliAuthStatus: async () => ({ failure: null, authentication: "authenticated", detail: null }),
    },
  );
  const ready = vi.fn<() => Promise<void>>(async () => {});
  renderWithProviders(<LoginRecovery agent="codex" name="Codex" retrying={false} onRetry={ready} />, {
    api,
    client: new QueryClient({ defaultOptions: { queries: { retry: false } } }),
  });
  await waitFor(() => expect(reads).toBe(1));
  fireEvent.click(screen.getByRole("button", { name: "我已登录，重新检查" }));
  expect((await screen.findByRole("alert")).textContent).toContain("未能确认 CLI 后台进程已退出");
  expect(ready).not.toHaveBeenCalled();
  expect(screen.queryByRole("button", { name: "我已登录，重新检查" })).toBeNull();
  expect(api.callsOf("chatInstallCli")).toEqual([]);
});
