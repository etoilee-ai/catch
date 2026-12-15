import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { CliInstallView, CliInstallResult } from "../src/api";
import { CliInstallRecovery } from "../src/widgets/CliInstallRecovery";
import { SourceInstallOptions } from "../src/widgets/SourceInstallOptions";
import { testData } from "./fixture";
import { createFakeApi, type FakeData } from "./support/fakeApi";
import { renderWithProviders } from "./support/renderWithProviders";

afterEach(cleanup);
const plan: CliInstallView = {
  blocked: null,
  action: "install",
  publisher: "OpenAI",
  source: "https://example.invalid/official-installer",
  location: "/Users/test/.local/bin/codex",
  operation: null,
  plan_id: "install-plan",
  phase: null,
  detail: null,
};
function setup(extra: Partial<FakeData> = {}) {
  const data = { ...testData, cliInstallPlan: plan, ...extra };
  const api = createFakeApi(data);
  const onReady = vi.fn<() => Promise<void>>(async () => {});
  renderWithProviders(<CliInstallRecovery agent="codex" onReady={onReady} />, { api });
  return { data, api, onReady };
}

it("requires an explicit install and leaves manual instructions collapsed", async () => {
  const { api } = setup();
  expect(await screen.findByRole("button", { name: "安装 Codex CLI" })).toBeTruthy();
  expect(screen.getByText("OpenAI 官方")).toBeTruthy();
  expect(screen.getByText(plan.location!)).toBeTruthy();
  expect(screen.getByText("手动安装").closest("details")?.open).toBe(false);
  expect(api.callsOf("chatInstallCli")).toEqual([]);
  expect(api.callsOf("openExternalUrl")).toEqual([]);
});

it("waits for official sign-in after installation, then recovers without sending a prompt", async () => {
  const { data, api, onReady } = setup({
    cliInstallResult: { failure: null, authentication: "required", detail: null },
  });
  const install = await screen.findByRole("button", { name: "安装 Codex CLI" });
  data.cliInstallPlan = { ...plan, action: "ready" };
  fireEvent.click(install);
  expect(await screen.findByRole("button", { name: "登录 Codex" })).toBeTruthy();
  expect(onReady).not.toHaveBeenCalled();
  data.cliInstallPlan = { ...plan, action: "ready" };
  data.cliInstallResult = { failure: null, authentication: "authenticated", detail: null };
  fireEvent.click(screen.getByRole("button", { name: "登录 Codex" }));
  await waitFor(() => expect(onReady).toHaveBeenCalledOnce());
  expect(api.callsOf("chatInstallCli")).toEqual([
    ["codex", false],
    ["codex", true],
  ]);
  expect(api.callsOf("chatPrompt")).toEqual([]);
});

it("guards duplicate presses and keeps the install label while waiting", async () => {
  let release!: (value: CliInstallResult) => void;
  const { api } = setup({
    cliInstallResult: () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  });
  const button = await screen.findByRole("button", { name: "安装 Codex CLI" });
  fireEvent.click(button);
  fireEvent.click(button);
  await waitFor(() => expect(button.getAttribute("aria-busy")).toBe("true"));
  expect(button.textContent).toContain("安装 Codex CLI");
  expect(api.callsOf("chatInstallCli")).toHaveLength(1);
  await act(async () => release({ failure: "cancelled", authentication: null, detail: null }));
});

it("shows an integrity failure with a retry and collapsed details", async () => {
  setup({ cliInstallResult: { failure: "integrity", authentication: null, detail: "unexpected SHA-256" } });
  fireEvent.click(await screen.findByRole("button", { name: "安装 Codex CLI" }));
  expect((await screen.findByRole("alert")).textContent).toContain("完整性检查未通过");
  expect(screen.getByRole("button", { name: "重试安装" })).toBeTruthy();
  expect(screen.queryByText("unexpected SHA-256")).toBeNull();
});

it("does not offer installation merely because an installed CLI has no history", async () => {
  const data: FakeData = { ...testData, cliInstallPlan: { ...plan, action: "ready" } };
  const api = createFakeApi(data);
  renderWithProviders(<SourceInstallOptions />, { api });
  expect(await screen.findByRole("heading", { name: "Codex CLI 已安装" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "安装 Codex CLI" })).toBeNull();
  expect(api.callsOf("chatInstallCli")).toEqual([]);
});

it("ignores streaming chat events while no CLI maintenance is pending", async () => {
  const data: FakeData = { ...testData, cliInstallPlan: { ...plan, action: "ready" } };
  const api = createFakeApi(data);
  let changed!: () => void;
  renderWithProviders(<CliInstallRecovery agent="codex" onReady={async () => {}} />, {
    api: {
      ...api,
      onChatChanged: async (callback) => {
        changed = callback;
        return () => {};
      },
    },
  });
  await screen.findByRole("heading", { name: "Codex CLI 已安装" });
  const reads = api.callsOf("chatCliInstallPlan").length;
  await act(async () => {
    for (let i = 0; i < 20; i++) changed();
    await new Promise((resolve) => setTimeout(resolve, 60));
  });
  expect(api.callsOf("chatCliInstallPlan")).toHaveLength(reads);
});

it("does not repeat setup or rescan on focus when the CLI is already ready", async () => {
  const data: FakeData = { ...testData, cliInstallPlan: { ...plan, action: "ready" } };
  const api = createFakeApi(data);
  const onReady = vi.fn<() => Promise<void>>(async () => {});
  let focus!: () => void;
  renderWithProviders(<CliInstallRecovery agent="codex" onReady={onReady} />, {
    api: {
      ...api,
      onWindowFocused: async (callback) => {
        focus = callback;
        return () => {};
      },
    },
  });
  await screen.findByRole("heading", { name: "Codex CLI 已安装" });
  await act(async () => {
    focus();
    await new Promise((resolve) => setTimeout(resolve, 60));
  });
  expect(api.callsOf("chatInstallCli")).toEqual([]);
  expect(onReady).not.toHaveBeenCalled();
});

it("keeps sign-in available and describes sign-in cancellation without asking to reinstall", async () => {
  const { data } = setup({ cliInstallResult: { failure: null, authentication: "required", detail: null } });
  const install = await screen.findByRole("button", { name: "安装 Codex CLI" });
  data.cliInstallPlan = { ...plan, action: "ready" };
  fireEvent.click(install);
  await screen.findByRole("button", { name: "登录 Codex" });
  data.cliInstallPlan = { ...plan, action: "ready" };
  data.cliInstallResult = { failure: "cancelled", authentication: null, detail: null };
  fireEvent.click(screen.getByRole("button", { name: "登录 Codex" }));
  expect((await screen.findByRole("alert")).textContent).toContain("已取消登录");
  expect(screen.getByRole("button", { name: "登录 Codex" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "重试安装" })).toBeNull();
});

it("verifies ready external installations on focus until conversation recovery succeeds", async () => {
  const api = createFakeApi({
    ...testData,
    cliInstallPlan: { ...plan, action: "ready" },
    cliInstallResult: { failure: null, authentication: "authenticated", detail: null },
  });
  const onReady = vi.fn<() => Promise<void>>(async () => {});
  let focus!: () => void;
  renderWithProviders(<CliInstallRecovery agent="codex" conversation onReady={onReady} />, {
    api: {
      ...api,
      onWindowFocused: async (callback) => {
        focus = callback;
        return () => {};
      },
    },
  });
  await screen.findByRole("heading", { name: "Codex CLI 已安装" });
  await act(async () => {
    focus();
    await new Promise((resolve) => setTimeout(resolve, 60));
  });
  await waitFor(() => expect(onReady).toHaveBeenCalledOnce());
  await act(async () => {
    focus();
    await new Promise((resolve) => setTimeout(resolve, 60));
  });
  expect(onReady).toHaveBeenCalledOnce();
});

it("offers installation again if the executable disappears before sign-in starts", async () => {
  const { data, api } = setup({
    cliInstallResult: { failure: null, authentication: "required", detail: null },
  });
  const install = await screen.findByRole("button", { name: "安装 Codex CLI" });
  data.cliInstallPlan = { ...plan, action: "ready" };
  fireEvent.click(install);
  await screen.findByRole("button", { name: "登录 Codex" });
  data.cliInstallResult = { failure: "failed", authentication: null, detail: "executable disappeared" };
  data.cliInstallPlan = plan;
  fireEvent.click(screen.getByRole("button", { name: "登录 Codex" }));
  await screen.findByRole("heading", { name: "需要安装 Codex CLI" });
  fireEvent.click(screen.getByRole("button", { name: "重试安装" }));
  await waitFor(() => expect(api.callsOf("chatInstallCli").at(-1)).toEqual(["codex", false]));
});

it.each(["busy", "active_chats"] as const)(
  "retains the %s prerequisite explanation when sign-in cannot start",
  async (failure) => {
    const { data } = setup({ cliInstallResult: { failure: null, authentication: "required", detail: null } });
    const install = await screen.findByRole("button", { name: "安装 Codex CLI" });
    data.cliInstallPlan = { ...plan, action: "ready" };
    fireEvent.click(install);
    await screen.findByRole("button", { name: "登录 Codex" });
    data.cliInstallResult = { failure, authentication: null, detail: null };
    data.cliInstallPlan = {
      ...plan,
      action: "ready",
      blocked: failure === "busy" ? "updating" : "active_chats",
    };
    fireEvent.click(screen.getByRole("button", { name: "登录 Codex" }));
    expect((await screen.findByRole("alert")).textContent).toContain(
      failure === "busy" ? "另一个 CLI 维护操作" : "关闭这个 Agent 的运行中对话",
    );
  },
);

it.each(["install", "update"] as const)(
  "keeps the %s failure explanation when a focus check records no new result",
  async (action) => {
    const api = createFakeApi({
      ...testData,
      cliInstallPlan: { ...plan, action },
      cliInstallResult: { failure: "failed", authentication: null, detail: "installer diagnostic" },
      cliUpdateResult: { failure: "failed", detail: "updater diagnostic" },
    });
    let focus!: () => void;
    renderWithProviders(<CliInstallRecovery agent="codex" onReady={async () => {}} />, {
      api: {
        ...api,
        onWindowFocused: async (callback) => {
          focus = callback;
          return () => {};
        },
      },
    });
    fireEvent.click(
      await screen.findByRole("button", { name: action === "install" ? "安装 Codex CLI" : "更新并继续" }),
    );
    const explanation = (await screen.findByRole("alert")).textContent;
    await act(async () => {
      focus();
      await new Promise((resolve) => setTimeout(resolve, 60));
    });
    expect(screen.getByRole("alert").textContent).toBe(explanation);
  },
);

it("starts the selected Claude Code native installer when both agents can be installed", async () => {
  const api = createFakeApi({
    ...testData,
    cliInstallResult: { failure: null, authentication: "required", detail: null },
  });
  const claude = { ...plan, publisher: "Anthropic", location: "/Users/test/.local/bin/claude" };
  renderWithProviders(<SourceInstallOptions />, {
    api: {
      ...api,
      chatCliInstallPlan: async (agent) => (agent === "claude-code" ? claude : plan),
    },
  });
  expect(await screen.findByRole("button", { name: "安装 Codex CLI" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "安装 Claude Code CLI" }));
  await waitFor(() => expect(api.callsOf("chatInstallCli")).toEqual([["claude-code", false]]));
  expect(api.callsOf("openExternalUrl")).toEqual([]);
});
