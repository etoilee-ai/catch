import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { testData } from "./fixture";
import { openSettings, renderApp } from "./renderApp";
import { createFakeApi } from "./support/fakeApi";
import { expectTechnicalDetails } from "./support/technicalDetails";

afterEach(cleanup);
const on = { available: true, enabled: true, registered: true, problem: null };

it("shows no switch when the installed helper is unavailable", async () => {
  renderApp(testData, "zh", createFakeApi(testData));
  openSettings();
  await screen.findByText("这个版本的 Catch 不发送诊断和使用统计。");
  expect(screen.queryByRole("switch", { name: /退出 Catch 后/ })).toBeNull();
});

it("saves opt-out and keeps it visible even if unregistering fails", async () => {
  const api = createFakeApi(testData);
  vi.spyOn(api, "backgroundArchiveSettings").mockResolvedValue(on);
  const save = vi.spyOn(api, "setBackgroundArchive").mockResolvedValue({
    ...on,
    enabled: false,
    registered: false,
    problem: { kind: "failed", detail: "launchctl refused" },
  });
  renderApp(testData, "zh", api);
  openSettings();
  const toggle = await screen.findByRole("switch", { name: /退出 Catch 后/ });
  fireEvent.click(toggle);
  await waitFor(() => expect(toggle.getAttribute("aria-checked")).toBe("false"));
  expect(save).toHaveBeenCalledWith(false);
  expectTechnicalDetails("launchctl refused");
  save.mockResolvedValue({ ...on, enabled: false, registered: false });
  fireEvent.click(screen.getByRole("button", { name: "重试清理" }));
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  expect(save).toHaveBeenLastCalledWith(false);
});

it("holds the existing value and disables further changes until saving finishes", async () => {
  const api = createFakeApi(testData);
  vi.spyOn(api, "backgroundArchiveSettings").mockResolvedValue(on);
  let finish!: () => void;
  const save = vi.spyOn(api, "setBackgroundArchive").mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = () => resolve({ ...on, enabled: false, registered: false });
      }),
  );
  renderApp(testData, "zh", api);
  openSettings();
  const toggle = await screen.findByRole("switch", { name: /退出 Catch 后/ });
  fireEvent.click(toggle);
  await waitFor(() => expect(toggle.getAttribute("aria-disabled")).toBe("true"));
  expect(toggle.getAttribute("aria-checked")).toBe("true");
  fireEvent.click(toggle);
  expect(save).toHaveBeenCalledTimes(1);
  finish();
  await waitFor(() => expect(toggle.getAttribute("aria-checked")).toBe("false"));
});

it.each([false, true])(
  "retries the requested change after a preference write failure (was %s)",
  async (previous) => {
    const api = createFakeApi(testData);
    vi.spyOn(api, "backgroundArchiveSettings").mockResolvedValue({ ...on, enabled: previous });
    const save = vi.spyOn(api, "setBackgroundArchive").mockRejectedValue(new Error("disk full"));
    renderApp(testData, "zh", api);
    openSettings();
    const toggle = await screen.findByRole("switch", { name: /退出 Catch 后/ });
    fireEvent.click(toggle);
    await screen.findByRole("alert");
    expect(toggle.getAttribute("aria-checked")).toBe(String(previous));
    save.mockResolvedValue({ ...on, enabled: !previous });
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    await waitFor(() => expect(toggle.getAttribute("aria-checked")).toBe(String(!previous)));
    expect(save).toHaveBeenLastCalledWith(!previous);
  },
);

it.each([false, true])(
  "retries reading without choosing a value, then explicitly repairs to %s",
  async (enabled) => {
    const api = createFakeApi(testData);
    const read = vi
      .spyOn(api, "backgroundArchiveSettings")
      .mockRejectedValue(new Error("invalid preference JSON"));
    const save = vi.spyOn(api, "setBackgroundArchive").mockResolvedValue({ ...on, enabled });
    renderApp(testData, "zh", api);
    openSettings();
    await screen.findByText(/没能读取后台收集设置/);
    expect(screen.queryByRole("switch", { name: /退出 Catch 后/ })).toBeNull();
    expect(screen.queryByText(/未能移除系统任务/)).toBeNull();
    expectTechnicalDetails("invalid preference JSON");
    const attempts = read.mock.calls.length;
    fireEvent.click(screen.getByRole("button", { name: "重新读取" }));
    await waitFor(() => expect(read.mock.calls.length).toBeGreaterThan(attempts));
    expect(save).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole("button", { name: enabled ? "开启后台收集" : "关闭后台收集" }));
    await waitFor(() => expect(save).toHaveBeenCalledWith(enabled));
    const toggle = await screen.findByRole("switch", { name: /退出 Catch 后/ });
    expect(toggle.getAttribute("aria-checked")).toBe(String(enabled));
  },
);

it("exposes a failed refresh instead of presenting the cached preference as current", async () => {
  const api = createFakeApi(testData);
  const read = vi.spyOn(api, "backgroundArchiveSettings").mockResolvedValue(on);
  const save = vi.spyOn(api, "setBackgroundArchive");
  renderApp(testData, "zh", api);
  openSettings();
  await screen.findByRole("switch", { name: /退出 Catch 后/ });
  read.mockRejectedValue(new Error("preference became unreadable"));
  fireEvent.click(screen.getByRole("button", { name: "来源与项目" }));
  fireEvent.click(screen.getByRole("button", { name: "通用" }));
  await screen.findByText(/没能读取后台收集设置/);
  expect(screen.queryByRole("switch", { name: /退出 Catch 后/ })).toBeNull();
  expect(save).not.toHaveBeenCalled();
});

it("refreshes an externally disabled job without changing the saved preference", async () => {
  const api = createFakeApi(testData);
  const read = vi.spyOn(api, "backgroundArchiveSettings").mockResolvedValue(on);
  const save = vi.spyOn(api, "setBackgroundArchive");
  renderApp(testData, "zh", api);
  openSettings();
  await screen.findByRole("switch", { name: /退出 Catch 后/ });
  read.mockResolvedValue({ ...on, registered: false, problem: { kind: "requires_approval" } });
  fireEvent.click(screen.getByRole("button", { name: "来源与项目" }));
  fireEvent.click(screen.getByRole("button", { name: "通用" }));
  await screen.findByText(/macOS 未授权/);
  expect(screen.getByRole("switch").getAttribute("aria-checked")).toBe("true");
  fireEvent.click(screen.getByRole("button", { name: "打开系统设置" }));
  await waitFor(() => expect(api.callsOf("openLoginItems")).toHaveLength(1));
  expect(save).not.toHaveBeenCalled();
});

it("keeps a successful opt-out when an older focus read completes late", async () => {
  const api = createFakeApi(testData);
  const read = vi.spyOn(api, "backgroundArchiveSettings").mockResolvedValue(on);
  vi.spyOn(api, "setBackgroundArchive").mockResolvedValue({ ...on, enabled: false, registered: false });
  let focus!: () => void;
  vi.spyOn(api, "onWindowFocused").mockImplementation(async (listener) => {
    focus = listener;
    return () => {};
  });
  renderApp(testData, "zh", api);
  openSettings();
  const toggle = await screen.findByRole("switch", { name: /退出 Catch 后/ });
  let finish!: (value: typeof on) => void;
  read.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  await act(async () => focus());
  fireEvent.click(toggle);
  await waitFor(() => expect(toggle.getAttribute("aria-checked")).toBe("false"));
  await act(async () => {
    finish(on);
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
  expect(toggle.getAttribute("aria-checked")).toBe("false");
});

it.each([
  ["not_loaded", /后台任务未加载/],
  ["registration_outdated", /后台任务配置已过期/],
  ["move_to_applications", /请将 Catch 移到「应用程序」/],
] as const)("explains %s without suggesting a permission change", async (kind, advice) => {
  const api = createFakeApi(testData);
  vi.spyOn(api, "backgroundArchiveSettings").mockResolvedValue({
    ...on,
    registered: false,
    problem: { kind },
  });
  renderApp(testData, "zh", api);
  openSettings();
  const notice = await screen.findByRole("alert");
  expect(notice.textContent).toMatch(advice);
  expect(notice.textContent).not.toContain("登录项");
  expect(screen.queryByRole("button", { name: /重新加载|更新配置/ }) === null).toBe(
    kind === "move_to_applications",
  );
});

it("keeps collection scope behind a separate disclosure that never changes the preference", async () => {
  const api = createFakeApi(testData);
  vi.spyOn(api, "backgroundArchiveSettings").mockResolvedValue(on);
  renderApp(testData, "zh", api);
  openSettings();
  const info = await screen.findByRole("button", { name: "收集说明" });
  expect(screen.queryByText(/软链接/)).toBeNull();
  fireEvent.click(info);
  expect(screen.getByText(/软链接/)).toBeTruthy();
  fireEvent.click(info);
  expect(screen.queryByText(/软链接/)).toBeNull();
  expect(api.callsOf("setBackgroundArchive")).toHaveLength(0);
});

it("keeps manual authorization instructions available if the system pane fails to open", async () => {
  const api = createFakeApi(testData);
  vi.spyOn(api, "backgroundArchiveSettings").mockResolvedValue({
    ...on,
    registered: false,
    problem: { kind: "requires_approval" },
  });
  vi.spyOn(api, "openLoginItems").mockRejectedValue(new Error("login items unavailable"));
  renderApp(testData, "zh", api);
  openSettings();
  fireEvent.click(await screen.findByRole("button", { name: "打开系统设置" }));
  await screen.findByText(/请在「登录项与扩展」中允许 Catch/);
  expectTechnicalDetails("login items unavailable");
  expect(api.callsOf("setBackgroundArchive")).toHaveLength(0);
});
