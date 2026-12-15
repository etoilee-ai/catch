import { QueryClient } from "@tanstack/react-query";
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { CliInstallView } from "../src/api";
import { LoginRecovery } from "../src/features/projects/conversation/LoginRecovery";
import { chatKeys } from "../src/queries/chat";
import { createFakeApi } from "./support/fakeApi";
import { renderWithProviders } from "./support/renderWithProviders";
import { testData } from "./fixture";

afterEach(cleanup);
const signing: CliInstallView = {
  blocked: null,
  action: "ready",
  phase: "signing_in",
  operation: "42",
  plan_id: null,
  location: null,
  detail: null,
  publisher: null,
  source: null,
};
const authenticated = { failure: null, authentication: "authenticated", detail: null } as const;

it.each([
  { outcome: "ready", logins: 1 },
  { outcome: "failed", logins: 1 },
  { outcome: "unconfirmed", logins: 0 },
] as const)("waits for an existing plan read before login: $outcome", async ({ outcome, logins }) => {
  const ready: CliInstallView = { ...signing, blocked: "active_chats", phase: null, operation: null };
  let resolve!: (plan: CliInstallView) => void;
  let reject!: (error: unknown) => void;
  const pending = new Promise<CliInstallView>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  let reads = 0;
  const api = createFakeApi(
    { ...testData, cliInstallResult: authenticated },
    { chatCliInstallPlan: () => (reads++ ? Promise.resolve(ready) : pending) },
  );
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const reconnect = vi.fn<() => void>();
  renderWithProviders(<LoginRecovery agent="codex" name="Codex" retrying={false} onRetry={reconnect} />, {
    api,
    client,
  });
  await waitFor(() => expect(api.callsOf("chatCliInstallPlan")).toHaveLength(1));
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "登录 Codex" }));
    fireEvent.click(screen.getByRole("button", { name: "登录 Codex" }));
  });
  const callsBeforeReadSettles = api.callsOf("chatInstallCli");
  const readsBeforeRelease = reads;
  await act(async () => {
    if (outcome === "unconfirmed") reject({ kind: "shutdown", reason: "unconfirmed" });
    else if (outcome === "failed") reject(new Error("plan temporarily unavailable"));
    else resolve(ready);
  });
  await waitFor(() =>
    expect(screen.queryByRole("button", { name: "登录 Codex" })?.getAttribute("aria-busy") === "true").toBe(
      false,
    ),
  );
  expect(callsBeforeReadSettles).toEqual([]);
  expect(readsBeforeRelease).toBe(1);
  expect(api.callsOf("chatInstallCli")).toEqual(logins ? [["codex", true]] : []);
  expect(reconnect).toHaveBeenCalledTimes(logins);
  expect(api.callsOf("chatCliAuthStatus")).toEqual([]);
  expect(api.callsOf("chatUpdateCli")).toEqual([]);
  expect(api.callsOf("chatPrompt")).toEqual([]);
});

it.each([
  {
    blocked: "active_chats",
    answer: authenticated,
    reconnects: 1,
    feedback: "在官方页面完成 Codex 授权后，Catch 会检查登录并恢复这条对话，草稿会保留。",
  },
  {
    blocked: "updating",
    answer: { failure: "busy", authentication: null, detail: null },
    reconnects: 0,
    feedback: "另一个 CLI 维护操作正在进行，完成后请重新检查。",
  },
] as const)(
  "lets backend login admission decide $blocked and retains its feedback",
  async ({ blocked, answer, reconnects, feedback }) => {
    const plan: CliInstallView = { ...signing, blocked, phase: null, operation: null };
    const api = createFakeApi({ ...testData, cliInstallPlan: plan, cliInstallResult: answer });
    const client = new QueryClient();
    client.setQueryData(chatKeys.cliInstall("codex"), plan);
    const reconnect = vi.fn<() => void>();
    renderWithProviders(<LoginRecovery agent="codex" name="Codex" retrying={false} onRetry={reconnect} />, {
      api,
      client,
    });
    await waitFor(() => expect(api.callsOf("chatCliInstallPlan")).toHaveLength(1));
    fireEvent.click(screen.getByRole("button", { name: "登录 Codex" }));
    await waitFor(() => expect(api.callsOf("chatInstallCli")).toEqual([["codex", true]]));
    expect(await screen.findByText(feedback)).toBeTruthy();
    await waitFor(() => expect(reconnect).toHaveBeenCalledTimes(reconnects));
  },
);

it("does not reconnect a signed-in check when its refreshed plan is occupied by an update", async () => {
  let reads = 0;
  const api = createFakeApi(
    { ...testData },
    {
      chatCliInstallPlan: async () => ({
        ...signing,
        phase: null,
        operation: null,
        blocked: reads++ ? "updating" : null,
      }),
      chatCliAuthStatus: async () => authenticated,
    },
  );
  const reconnect = vi.fn<() => void>();
  renderWithProviders(<LoginRecovery agent="codex" name="Codex" retrying={false} onRetry={reconnect} />, {
    api,
  });
  await waitFor(() => expect(reads).toBe(1));
  fireEvent.click(screen.getByRole("button", { name: "我已登录，重新检查" }));
  await waitFor(() => expect(reads).toBeGreaterThan(1));
  expect(reconnect).not.toHaveBeenCalled();
  expect((await screen.findByRole("alert")).textContent).toContain("另一个 CLI 维护操作");
});

it("rechecks stale sign-in progress before reconnecting and only probes authentication", async () => {
  const api = createFakeApi({ ...testData });
  const plan = vi
    .fn<typeof api.chatCliInstallPlan>()
    .mockResolvedValueOnce(signing)
    .mockResolvedValue({ ...signing, phase: null, operation: null });
  const check = vi.fn<typeof api.chatCliAuthStatus>().mockResolvedValue(authenticated);
  const reconnect = vi.fn<() => void>();
  renderWithProviders(<LoginRecovery agent="codex" name="Codex" retrying={false} onRetry={reconnect} />, {
    api: { ...api, chatCliInstallPlan: plan, chatCliAuthStatus: check },
    client: new QueryClient({ defaultOptions: { queries: { retry: false } } }),
  });
  await screen.findByRole("button", { name: "取消登录" });
  fireEvent.click(screen.getByRole("button", { name: "我已登录，重新检查" }));
  await waitFor(() => expect(reconnect).toHaveBeenCalledTimes(1));
  expect(check).toHaveBeenCalledWith("codex");
  expect(api.callsOf("chatInstallCli")).toEqual([]);
});

it("keeps cancellation accessible until the tracked login settles", async () => {
  const api = createFakeApi({ ...testData, cliInstallPlan: signing });
  const close = vi.fn<() => void>();
  renderWithProviders(<LoginRecovery agent="codex" name="Codex" retrying={false} onClose={close} />, {
    api,
    client: new QueryClient(),
  });
  const cancel = await screen.findByRole("button", { name: "取消登录" });
  fireEvent.click(screen.getByRole("button", { name: "关闭连接" }));
  expect(close).not.toHaveBeenCalled();
  fireEvent.click(cancel);
  await waitFor(() => expect(api.callsOf("chatCancelCliInstall")).toEqual([["codex", "42"]]));
});

it("gives a signed-in handoff without a session an explicit exit without replaying its prompt", async () => {
  const api = createFakeApi({ ...testData, cliInstallResult: authenticated });
  const close = vi.fn<() => void>();
  renderWithProviders(<LoginRecovery agent="codex" name="Codex" retrying={false} onClose={close} />, {
    api,
    client: new QueryClient(),
  });
  fireEvent.click(screen.getByRole("button", { name: "登录 Codex" }));
  await screen.findByRole("heading", { name: "Codex 已登录" });
  fireEvent.click(screen.getByRole("button", { name: "关闭这次接力" }));
  expect(close).toHaveBeenCalledTimes(1);
  expect(api.callsOf("chatOpen")).toEqual([]);
  expect(api.callsOf("chatPrompt")).toEqual([]);
  expect(api.callsOf("chatStartHandoff")).toEqual([]);
});

it("explains manual login in the user's language and keeps the terminal instruction in details", async () => {
  const api = createFakeApi({
    ...testData,
    cliInstallResult: { failure: "manual_login", authentication: null, detail: "Run /login inside the CLI." },
  });
  renderWithProviders(
    <LoginRecovery agent="codex" name="Codex" detail="Connection diagnostic" retrying={false} />,
    {
      api,
      client: new QueryClient(),
    },
  );
  fireEvent.click(screen.getByRole("button", { name: "登录 Codex" }));
  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toContain("请在终端中登录");
  expect(screen.queryByText("Run /login inside the CLI.")).toBeNull();
  expect(screen.getByRole("button", { name: "详情" })).toBeDefined();
  fireEvent.click(screen.getByRole("button", { name: "终端登录步骤" }));
  await screen.findByText("Run /login inside the CLI.");
});

it("reconnects on confirmed auth when refreshing previously idle progress fails", async () => {
  const api = createFakeApi({ ...testData });
  const plan = vi
    .fn<typeof api.chatCliInstallPlan>()
    .mockResolvedValueOnce({ ...signing, phase: null, operation: null })
    .mockRejectedValue(new Error("progress temporarily unavailable"));
  const reconnect = vi.fn<() => void>();
  renderWithProviders(<LoginRecovery agent="codex" name="Codex" retrying={false} onRetry={reconnect} />, {
    api: { ...api, chatCliInstallPlan: plan, chatCliAuthStatus: async () => authenticated },
    client: new QueryClient({ defaultOptions: { queries: { retry: false } } }),
  });
  await waitFor(() => expect(plan).toHaveBeenCalledTimes(1));
  fireEvent.click(screen.getByRole("button", { name: "我已登录，重新检查" }));
  await waitFor(() => expect(reconnect).toHaveBeenCalledTimes(1));
  expect(api.callsOf("chatInstallCli")).toEqual([]);
});

it("allows closing after the host confirms the cached operation no longer exists", async () => {
  const api = createFakeApi({ ...testData });
  const close = vi.fn<() => void>();
  const plan = vi
    .fn<typeof api.chatCliInstallPlan>()
    .mockResolvedValueOnce(signing)
    .mockRejectedValue(new Error("offline"));
  renderWithProviders(<LoginRecovery agent="codex" name="Codex" retrying={false} onClose={close} />, {
    api: { ...api, chatCliInstallPlan: plan, chatCancelCliInstall: async () => false },
    client: new QueryClient({ defaultOptions: { queries: { retry: false } } }),
  });
  fireEvent.click(await screen.findByRole("button", { name: "取消登录" }));
  await waitFor(() => expect(screen.queryByRole("button", { name: "取消登录" })).toBeNull());
  fireEvent.click(screen.getByRole("button", { name: "关闭连接" }));
  expect(close).toHaveBeenCalledOnce();
});

it("keeps the handoff sign-in cancellable until maintenance settles", async () => {
  const api = createFakeApi({ ...testData, cliInstallPlan: signing });
  const check = vi.fn<typeof api.chatCliAuthStatus>().mockResolvedValue(authenticated);
  renderWithProviders(
    <LoginRecovery agent="codex" name="Codex" retrying={false} onClose={vi.fn<() => void>()} />,
    { api: { ...api, chatCliAuthStatus: check }, client: new QueryClient() },
  );
  await screen.findByRole("button", { name: "取消登录" });
  fireEvent.click(screen.getByRole("button", { name: "我已登录，重新检查" }));
  await waitFor(() => expect(api.callsOf("chatCliInstallPlan").length).toBeGreaterThan(1));
  expect(check).toHaveBeenCalledOnce();
  expect(screen.queryByRole("heading", { name: "Codex 已登录" })).toBeNull();
  expect(screen.getByRole("button", { name: "取消登录" })).toBeDefined();
});

it("shows a retryable progress error when an active cached sign-in prevents recovery", async () => {
  const api = createFakeApi({ ...testData });
  const plan = vi
    .fn<typeof api.chatCliInstallPlan>()
    .mockResolvedValueOnce(signing)
    .mockRejectedValue(new Error("offline"));
  const reconnect = vi.fn<() => void>();
  renderWithProviders(<LoginRecovery agent="codex" name="Codex" retrying={false} onRetry={reconnect} />, {
    api: { ...api, chatCliInstallPlan: plan, chatCliAuthStatus: async () => authenticated },
    client: new QueryClient({ defaultOptions: { queries: { retry: false } } }),
  });
  await screen.findByRole("button", { name: "取消登录" });
  fireEvent.click(screen.getByRole("button", { name: "我已登录，重新检查" }));
  expect((await screen.findByRole("alert")).textContent).toContain("暂时无法确认登录进度");
  expect(reconnect).not.toHaveBeenCalled();
});

it("rechecks authorization after cancellation races with a completed login", async () => {
  const api = createFakeApi({ ...testData });
  const plan = vi
    .fn<typeof api.chatCliInstallPlan>()
    .mockResolvedValueOnce(signing)
    .mockResolvedValue({ ...signing, phase: null, operation: null });
  const reconnect = vi.fn<() => void>();
  renderWithProviders(<LoginRecovery agent="codex" name="Codex" retrying={false} onRetry={reconnect} />, {
    api: {
      ...api,
      chatCliInstallPlan: plan,
      chatCancelCliInstall: async () => false,
      chatCliAuthStatus: async () => authenticated,
    },
    client: new QueryClient(),
  });
  fireEvent.click(await screen.findByRole("button", { name: "取消登录" }));
  await waitFor(() => expect(reconnect).toHaveBeenCalledOnce());
  expect(api.callsOf("chatInstallCli")).toEqual([]);
});

it.each([
  { fresh: "cleared", reconnects: 1 },
  { fresh: "updating", reconnects: 0 },
  { fresh: "verifying", reconnects: 0 },
  { fresh: "unconfirmed", reconnects: 0 },
] as const)("rechecks cached maintenance admission after login: $fresh", async ({ fresh, reconnects }) => {
  const updating: CliInstallView = {
    ...signing,
    action: "busy",
    blocked: "updating",
    phase: null,
    operation: null,
  };
  let reads = 0;
  const api = createFakeApi(
    { ...testData, cliInstallResult: authenticated },
    {
      chatCliInstallPlan: async () => {
        if (++reads === 1 || fresh === "updating") return updating;
        if (fresh === "unconfirmed") throw { kind: "shutdown", reason: "unconfirmed" };
        return fresh === "verifying"
          ? { ...signing, phase: "verifying" }
          : { ...updating, action: "ready", blocked: "active_chats" };
      },
    },
  );
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const reconnect = vi.fn<() => void>();
  renderWithProviders(<LoginRecovery agent="codex" name="Codex" retrying={false} onRetry={reconnect} />, {
    api,
    client,
  });
  await waitFor(() =>
    expect(client.getQueryData<CliInstallView>(chatKeys.cliInstall("codex"))?.blocked).toBe("updating"),
  );
  fireEvent.click(screen.getByRole("button", { name: "登录 Codex" }));
  await waitFor(() => expect(reads).toBeGreaterThan(1));
  await waitFor(() => expect(client.isFetching({ queryKey: chatKeys.cliInstall("codex") })).toBe(0));
  // A completed action clears pending; an unconfirmed exit removes its controls altogether.
  await waitFor(() =>
    expect(screen.queryByRole("button", { name: "登录 Codex" })?.getAttribute("aria-busy") === "true").toBe(
      false,
    ),
  );
  expect(reconnect).toHaveBeenCalledTimes(reconnects);
  expect(api.callsOf("chatInstallCli")).toEqual([["codex", true]]);
  expect(api.callsOf("chatPrompt")).toEqual([]);
});
