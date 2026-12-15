import { QueryClient } from "@tanstack/react-query";
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { backgroundArchiveKeys } from "../src/queries/background-archive";
import { BackgroundArchiveSettings } from "../src/widgets/BackgroundArchiveSettings";
import { testData } from "./fixture";
import { createFakeApi } from "./support/fakeApi";
import { renderWithProviders } from "./support/renderWithProviders";

const platform = vi.hoisted(() => ({ mac: true }));
vi.mock("../src/lib/platform", () => ({
  get isMac() {
    return platform.mac;
  },
}));
afterEach(() => {
  cleanup();
  platform.mac = true;
});
const on = { available: true, enabled: true, registered: true, problem: null };

it("directs a failed initial read to explicit recovery without promising scheduled collection", async () => {
  const api = createFakeApi(testData);
  vi.spyOn(api, "backgroundArchiveSettings").mockRejectedValue(new Error("invalid preference JSON"));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  renderWithProviders(
    <BackgroundArchiveSettings firstRun={{ note: null, action: null, markdown: null, hint: null }} />,
    { api, client },
  );
  await screen.findByText(/暂时无法确认后台收集状态/);
  fireEvent.click(screen.getByRole("button", { name: "查看设置" }));
  expect(screen.getByRole("button", { name: "重新读取" })).toBeTruthy();
  expect(screen.queryByRole("switch")).toBeNull();
  expect(screen.queryByText(/每 6 小时/)).toBeNull();
  expect(screen.queryByText(/invalid preference/)).toBeNull();
});

it("replaces a cached enabled notice after the next read fails", async () => {
  const api = createFakeApi(testData);
  const read = vi.spyOn(api, "backgroundArchiveSettings").mockResolvedValue(on);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  renderWithProviders(
    <BackgroundArchiveSettings firstRun={{ note: null, action: null, markdown: null, hint: null }} />,
    { api, client },
  );
  await screen.findByText(/每 6 小时/);
  read.mockRejectedValue(new Error("unreadable"));
  await act(() => client.invalidateQueries({ queryKey: backgroundArchiveKeys.settings }));
  await screen.findByText(/暂时无法确认后台收集状态/);
  expect(screen.queryByText(/每 6 小时/)).toBeNull();
});

it.each(["unavailable", "failed"])("keeps the notice hidden on unsupported platforms (%s)", async (mode) => {
  platform.mac = false;
  const api = createFakeApi(testData);
  const read = vi.spyOn(api, "backgroundArchiveSettings");
  if (mode === "failed") read.mockRejectedValue(new Error("IPC unavailable"));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await client.fetchQuery({ queryKey: backgroundArchiveKeys.settings, queryFn: read }).catch(() => {});
  const { container } = renderWithProviders(
    <BackgroundArchiveSettings firstRun={{ note: null, action: null, markdown: null, hint: null }} />,
    { api, client },
  );
  expect(container.textContent).toBe("管理数据");
});

it("lets a first-time user opt out and reopen the controls without leaving onboarding", async () => {
  const api = createFakeApi(testData);
  vi.spyOn(api, "backgroundArchiveSettings").mockResolvedValue(on);
  const save = vi
    .spyOn(api, "setBackgroundArchive")
    .mockResolvedValue({ ...on, enabled: false, registered: false });
  renderWithProviders(
    <BackgroundArchiveSettings firstRun={{ note: null, action: null, markdown: null, hint: null }} />,
    { api },
  );
  fireEvent.click(await screen.findByRole("button", { name: "管理数据" }));
  fireEvent.click(screen.getByRole("switch"));
  await screen.findByText(/开启后，在登录时/);
  expect(save).toHaveBeenCalledWith(false);
  fireEvent.click(screen.getByRole("button", { name: "收起" }));
  expect(screen.queryByText(/退出 Catch 后仍/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "管理数据" }));
  expect(screen.getByRole("switch").getAttribute("aria-checked")).toBe("false");
});

it("keeps a failed opt-out and its retry across the handoff to Settings", async () => {
  const api = createFakeApi(testData);
  const client = new QueryClient();
  vi.spyOn(api, "backgroundArchiveSettings").mockResolvedValue(on);
  let fail!: () => void;
  const save = vi
    .spyOn(api, "setBackgroundArchive")
    .mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          fail = () => reject(new Error("disk full"));
        }),
    )
    .mockResolvedValue({ ...on, enabled: false, registered: false });
  const first = renderWithProviders(
    <BackgroundArchiveSettings firstRun={{ note: null, action: null, markdown: null, hint: null }} />,
    { api, client },
  );
  fireEvent.click(await screen.findByRole("button", { name: "管理数据" }));
  await act(async () => {
    fireEvent.click(screen.getByRole("switch"));
  });
  first.unmount();
  renderWithProviders(<BackgroundArchiveSettings />, { api, client });
  fireEvent.click(await screen.findByRole("switch"));
  expect(save).toHaveBeenCalledTimes(1);
  await act(async () => fail());
  await screen.findByText(/没能保存后台收集设置/);
  fireEvent.click(screen.getByRole("button", { name: "重试" }));
  await screen.findByText(/仅在 Catch 运行时/);
  expect(save.mock.calls).toEqual([[false], [false]]);
  expect(screen.queryByRole("alert")).toBeNull();
});

it("keeps first-run recovery and keyboard focus during a failed reread", async () => {
  const api = createFakeApi(testData);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  let reject!: () => void;
  const read = vi
    .spyOn(api, "backgroundArchiveSettings")
    .mockRejectedValueOnce(new Error("initial failure"))
    .mockImplementationOnce(
      () =>
        new Promise((_, fail) => {
          reject = () => fail(new Error("another failure"));
        }),
    );
  renderWithProviders(
    <BackgroundArchiveSettings firstRun={{ note: null, action: null, markdown: null, hint: null }} />,
    { api, client },
  );
  fireEvent.click(await screen.findByRole("button", { name: "查看设置" }));
  const retry = screen.getByRole("button", { name: "重新读取" });
  retry.focus();
  fireEvent.click(retry);
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(document.activeElement).toBe(retry);
  expect(retry.getAttribute("aria-busy")).toBe("true");
  expect(screen.getByRole("button", { name: "关闭后台收集" }).hasAttribute("disabled")).toBe(true);
  fireEvent.click(retry);
  expect(read).toHaveBeenCalledTimes(2);
  await act(async () => reject());
  await waitFor(() => expect(retry.getAttribute("aria-busy")).toBe("false"));
  expect(document.activeElement).toBe(retry);
  expect(screen.queryByRole("switch")).toBeNull();
  expect(api.callsOf("setBackgroundArchive")).toHaveLength(0);
});

it("toggles from the visible name while keeping the first-run info button independent", async () => {
  const api = createFakeApi(testData);
  vi.spyOn(api, "backgroundArchiveSettings").mockResolvedValue(on);
  const save = vi
    .spyOn(api, "setBackgroundArchive")
    .mockResolvedValue({ ...on, enabled: false, registered: false });
  renderWithProviders(
    <BackgroundArchiveSettings firstRun={{ note: null, action: null, markdown: null, hint: null }} />,
    { api },
  );
  fireEvent.click(await screen.findByRole("button", { name: "管理数据" }));
  fireEvent.click(screen.getByRole("button", { name: "收集说明" }));
  expect(save).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("退出 Catch 后收集新对话"));
  await screen.findByText(/开启后，在登录时/);
  expect(save.mock.calls).toEqual([[false]]);
});

it("retains expanded details and focus when a window refresh also fails", async () => {
  const api = createFakeApi(testData);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  let focus!: () => void;
  vi.spyOn(api, "onWindowFocused").mockImplementation(async (listener) => {
    focus = listener;
    return () => {};
  });
  let reject!: () => void;
  vi.spyOn(api, "backgroundArchiveSettings")
    .mockRejectedValueOnce(new Error("first error"))
    .mockImplementationOnce(
      () =>
        new Promise((_, fail) => {
          reject = () => fail(new Error("next error"));
        }),
    )
    .mockResolvedValue(on);
  renderWithProviders(
    <BackgroundArchiveSettings firstRun={{ note: null, action: null, markdown: null, hint: null }} />,
    { api, client },
  );
  fireEvent.click(await screen.findByRole("button", { name: "查看设置" }));
  fireEvent.click(screen.getByRole("button", { name: "详情" }));
  const copy = screen.getByRole("button", { name: /复制/ });
  copy.focus();
  await act(async () => {
    focus();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(document.activeElement).toBe(copy);
  expect(screen.getByText("first error")).toBeTruthy();
  await act(async () => reject());
  await screen.findByText("next error");
  expect(document.activeElement).toBe(copy);
  await act(async () => focus());
  await screen.findByRole("switch");
  expect(screen.queryByText("next error")).toBeNull();
});
