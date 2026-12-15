import { QueryClient } from "@tanstack/react-query";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import type { CliInstallView, CliInstallResult } from "../src/api";
import { CliInstallRecovery } from "../src/widgets/CliInstallRecovery";
import { testData } from "./fixture";
import { createFakeApi } from "./support/fakeApi";
import { renderWithProviders } from "./support/renderWithProviders";

afterEach(cleanup);

const plan: CliInstallView = {
  blocked: null,
  action: "install",
  publisher: "OpenAI",
  source: null,
  location: "/Users/test/.local/bin/codex",
  operation: null,
  plan_id: null,
  phase: null,
  detail: null,
};

function setup(answer: CliInstallResult) {
  let failRefresh = false;
  const data = { ...testData, cliInstallPlan: plan, cliInstallResult: answer };
  const api = createFakeApi(data);
  const onReady = vi.fn<() => Promise<void>>(async () => {});
  renderWithProviders(<CliInstallRecovery agent="codex" onReady={onReady} />, {
    client: new QueryClient({ defaultOptions: { queries: { retry: false } } }),
    api: {
      ...api,
      chatCliInstallPlan: async () => {
        if (failRefresh) throw new Error("plan unavailable");
        return data.cliInstallPlan;
      },
      chatInstallCli: async (...args) => {
        if (api.callsOf("chatInstallCli").length === 0) failRefresh = true;
        return api.chatInstallCli(...args);
      },
    },
  });
  return { api, onReady, allowRefresh: () => (failRefresh = false), data };
}

it("retains the completed integrity result and its diagnostic when refreshing the plan fails", async () => {
  setup({ failure: "integrity", authentication: null, detail: "installer SHA mismatch" });
  fireEvent.click(await screen.findByRole("button", { name: "安装 Codex CLI" }));
  await waitFor(() => expect(screen.getByRole("status").textContent).toContain("完整性检查未通过"));
  await screen.findByText("没能完成检查或恢复，请重新检查或按官方指引修复。");
  for (const button of screen.getAllByRole("button", { name: "详情" })) fireEvent.click(button);
  expect(await screen.findByText("installer SHA mismatch")).toBeTruthy();
  expect(screen.getByText("plan unavailable")).toBeTruthy();
});

it("keeps the verified installation and pending sign-in while requiring a fresh plan before login", async () => {
  const { api, onReady, allowRefresh, data } = setup({
    failure: null,
    authentication: "required",
    detail: null,
  });
  fireEvent.click(await screen.findByRole("button", { name: "安装 Codex CLI" }));
  await screen.findByRole("heading", { name: "Codex CLI 已安装，需要登录" });
  expect(screen.queryByRole("button", { name: "重试安装" })).toBeNull();
  expect(screen.queryByRole("button", { name: "登录 Codex" })).toBeNull();
  expect(api.callsOf("chatInstallCli")).toEqual([["codex", false]]);
  expect(onReady).not.toHaveBeenCalled();
  data.cliInstallPlan = { ...plan, action: "ready" };
  allowRefresh();
  fireEvent.click(screen.getByRole("button", { name: "重新检查" }));
  await waitFor(() => expect(api.callsOf("chatCliAuthStatus")).toEqual([["codex"]]));
  expect(api.callsOf("chatInstallCli")).toEqual([["codex", false]]);
  expect(api.callsOf("chatUpdateCli")).toEqual([]);
  expect(await screen.findByRole("button", { name: "登录 Codex" })).toBeTruthy();
  expect(onReady).not.toHaveBeenCalled();
});

it("clears an earlier check error after a successful retry still reports installation is needed", async () => {
  const api = createFakeApi({ ...testData, cliInstallPlan: plan });
  let failCheck = false;
  renderWithProviders(<CliInstallRecovery agent="codex" onReady={async () => {}} />, {
    client: new QueryClient({ defaultOptions: { queries: { retry: false } } }),
    api: {
      ...api,
      chatCliInstallPlan: async () => {
        if (failCheck) throw new Error("temporary check failure");
        return plan;
      },
    },
  });
  await screen.findByRole("button", { name: "安装 Codex CLI" });
  failCheck = true;
  fireEvent.click(screen.getByRole("button", { name: "重新检查" }));
  expect((await screen.findByRole("alert")).textContent).toContain("没能完成检查或恢复");
  failCheck = false;
  fireEvent.click(await screen.findByRole("button", { name: "重新检查" }));
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  expect(screen.getByRole("button", { name: "安装 Codex CLI" })).toBeTruthy();
  expect(api.callsOf("chatInstallCli")).toEqual([]);
});
