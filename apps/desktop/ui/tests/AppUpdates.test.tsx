import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterAll, beforeAll, afterEach, expect, it, vi } from "vitest";

import { testData } from "./fixture";
import { renderApp } from "./renderApp";
import { createFakeApi } from "./support/fakeApi";

const originalShow = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, "showModal");
const originalClose = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, "close");
beforeAll(() => {
  Object.defineProperty(HTMLDialogElement.prototype, "showModal", {
    configurable: true,
    value: function (this: HTMLDialogElement) {
      this.open = true;
    },
  });
  Object.defineProperty(HTMLDialogElement.prototype, "close", {
    configurable: true,
    value: function (this: HTMLDialogElement) {
      this.open = false;
    },
  });
});
afterAll(() => {
  for (const [name, original] of [
    ["showModal", originalShow],
    ["close", originalClose],
  ] as const) {
    if (original) Object.defineProperty(HTMLDialogElement.prototype, name, original);
    else Reflect.deleteProperty(HTMLDialogElement.prototype, name);
  }
});

afterEach(cleanup);

it("keeps the target version visible once while downloading and installing", async () => {
  let finishDownload!: () => void;
  const data = {
    ...testData,
    updates: {
      check: async () => ({
        version: "0.6.0",
        notes: "## 0.6.0\n\n- 更新说明。",
        download: () =>
          new Promise<void>((resolve) => {
            finishDownload = resolve;
          }),
        install: () => new Promise<void>(() => {}),
        close: async () => {},
      }),
      restart: async () => {},
    },
  };
  renderApp(data, "zh", createFakeApi(data));
  fireEvent.click(await screen.findByRole("button", { name: "设置，有未读更新" }));
  const downloading = await screen.findByRole("status");
  await waitFor(() => expect(downloading.textContent).toContain("正在下载"));
  expect(downloading.textContent).toContain("0.6.0");
  expect(downloading.closest(".update-card")?.textContent?.match(/0\.6\.0/gu)).toHaveLength(1);
  await act(async () => finishDownload());
  fireEvent.click(await screen.findByRole("button", { name: "重启更新" }));
  const installing = await screen.findByRole("status");
  await waitFor(() => expect(installing.textContent).toContain("正在安装并重启"));
  expect(installing.textContent).toContain("0.6.0");
  expect(installing.closest(".update-card")?.textContent?.match(/0\.6\.0/gu)).toHaveLength(1);
});

it("shows the new version once, keeps NEW and emphasizes authored titles without guessing", async () => {
  const data = {
    ...testData,
    updates: {
      check: async () => ({
        version: "0.5.0",
        notes:
          "## 0.5.0\n\n- **更新重试**：修复更新失败后无法重试的问题。\n- 没有短标题的手动说明保持原文。\n\n## 兼容说明\n保留手动说明的其他标题。",
        download: async () => {},
        install: async () => {},
        close: async () => {},
      }),
      restart: async () => {},
    },
  };
  renderApp(data, "zh", createFakeApi(data));
  fireEvent.click(await screen.findByRole("button", { name: "设置，有未读更新" }));
  const title = await screen.findByText("更新重试");
  expect(title.tagName).toBe("STRONG");
  const card = title.closest(".update-card")!;
  expect(card.textContent?.match(/0\.5\.0/gu)).toHaveLength(1);
  expect(card.textContent).toContain("NEW");
  expect(card.textContent).not.toContain("更新内容");
  expect(card.textContent).toContain("兼容说明");
  expect(card.textContent).toContain("没有短标题的手动说明保持原文。");
  expect(card.querySelectorAll("strong")).toHaveLength(1);
});

it("waits for backend exit, refuses installation on timeout, and retries without downloading again", async () => {
  const order: string[] = [];
  const install = vi.fn<() => Promise<void>>(async () => {
    order.push("install");
  });
  const restart = vi.fn<() => Promise<void>>(async () => {
    order.push("restart");
  });
  const download = vi.fn<() => Promise<void>>(async () => {});
  const data = {
    ...testData,
    updates: {
      check: async () => ({ version: "0.2.0", notes: "", download, install, close: async () => {} }),
      restart,
    },
  };
  const api = createFakeApi(data);
  let fail!: (error: unknown) => void;
  const stopping = new Promise<number | null>((_resolve, reject) => {
    fail = reject;
  });
  const prepare = vi
    .spyOn(api, "prepareAppUpdate")
    .mockImplementationOnce(() => stopping)
    .mockImplementation(async () => {
      order.push("stopped");
      return null;
    });
  // The update is noted before the install, which on Windows exits Catch before it could report.
  vi.spyOn(api, "track").mockImplementation(async (event) => {
    order.push(event.event);
  });
  renderApp(data, "zh", api);
  fireEvent.click(await screen.findByRole("button", { name: "设置，有未读更新" }));
  fireEvent.click(await screen.findByRole("button", { name: "重启更新" }));
  expect(install).not.toHaveBeenCalled();
  expect(restart).not.toHaveBeenCalled();
  expect(prepare).toHaveBeenCalledOnce();
  await act(async () => {
    fail({ kind: "shutdown", reason: "unconfirmed" });
  });
  expect(await screen.findByRole("alert")).toHaveProperty(
    "textContent",
    expect.stringContaining("还无法确认对话和同步已结束"),
  );
  expect(install).not.toHaveBeenCalled();
  expect(restart).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "重启更新" }));
  await waitFor(() => expect(restart).toHaveBeenCalledOnce());
  expect(order).toEqual(["stopped", "update_starting", "install", "restart"]);
  expect(download).toHaveBeenCalledOnce();
});

it("explains stopped work after installation fails and retries only restart after installation succeeds", async () => {
  const install = vi
    .fn<() => Promise<void>>()
    .mockRejectedValueOnce(new Error("installer busy"))
    .mockResolvedValue(undefined);
  const restart = vi
    .fn<() => Promise<void>>()
    .mockRejectedValueOnce(new Error("restart refused"))
    .mockResolvedValue(undefined);
  const data = {
    ...testData,
    updates: {
      check: async () => ({
        version: "0.3.0",
        notes: "",
        download: async () => {},
        install,
        close: async () => {},
      }),
      restart,
    },
  };
  renderApp(data, "zh", createFakeApi(data));
  fireEvent.click(await screen.findByRole("button", { name: "设置，有未读更新" }));
  fireEvent.click(await screen.findByRole("button", { name: "重启更新" }));
  expect(await screen.findByText("对话和同步已停止。可以重试，或退出并重新打开 Catch。")).toBeTruthy();
  expect(screen.getByRole("alert").textContent).toContain("没能安装更新。请重试。");
  expect(restart).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "重启更新" }));
  const retryRestart = await screen.findByRole("button", { name: "重启 Catch" });
  expect(screen.getByRole("alert").textContent).toContain("没能重启 Catch。请重试。");
  fireEvent.click(retryRestart);
  await waitFor(() => expect(restart).toHaveBeenCalledTimes(2));
  expect(install).toHaveBeenCalledTimes(2);
});

it("updates from the rail with one click and opens release notes separately", async () => {
  const download = vi.fn<() => Promise<void>>(async () => {});
  const install = vi.fn<() => Promise<void>>(async () => {});
  const restart = vi.fn<() => Promise<void>>(async () => {});
  const data = {
    ...testData,
    updates: {
      check: async () => ({ version: "0.4.0", notes: "", download, install, close: async () => {} }),
      restart,
    },
  };
  const api = createFakeApi(data);
  const prepare = vi.spyOn(api, "prepareAppUpdate");
  renderApp(data, "zh", api);
  await screen.findByRole("button", { name: "重启更新 · v0.4.0" });
  expect(download).toHaveBeenCalledOnce();
  expect(install).not.toHaveBeenCalled();
  expect(prepare).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "更新说明" }));
  expect(await screen.findByRole("heading", { name: "通用" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "返回" }));
  expect(screen.queryByRole("button", { name: "设置，有未读更新" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "重启更新 · v0.4.0" }));
  await waitFor(() => expect(restart).toHaveBeenCalledOnce());
  expect(prepare).toHaveBeenCalledWith(false);
  expect(install).toHaveBeenCalledOnce();
  expect(screen.queryByRole("alertdialog", { name: "停止对话并更新？" })).toBeNull();
});

it("asks before interrupting conversations and leaves work running when deferred", async () => {
  const install = vi.fn<() => Promise<void>>(async () => {});
  const restart = vi.fn<() => Promise<void>>(async () => {});
  const data = {
    ...testData,
    updates: {
      check: async () => ({
        version: "0.4.0",
        notes: "",
        download: async () => {},
        install,
        close: async () => {},
      }),
      restart,
    },
  };
  const api = createFakeApi(data);
  const prepare = vi.spyOn(api, "prepareAppUpdate").mockResolvedValue(2);
  renderApp(data, "zh", api);
  fireEvent.click(await screen.findByRole("button", { name: "重启更新 · v0.4.0" }));
  expect(await screen.findByRole("alertdialog", { name: "停止对话并更新？" })).toBeTruthy();
  expect(screen.getByText("有 2 个对话还在进行，更新将停止它们并重启 Catch。")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "稍后" }));
  expect(prepare).toHaveBeenCalledOnce();
  expect(install).not.toHaveBeenCalled();
  expect(restart).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "重启更新 · v0.4.0" }));
  await screen.findByRole("button", { name: "停止并更新" });
  prepare.mockResolvedValue(null);
  fireEvent.click(screen.getByRole("button", { name: "停止并更新" }));
  await waitFor(() => expect(restart).toHaveBeenCalledOnce());
  expect(prepare.mock.calls).toEqual([[false], [false], [true]]);
  expect(install).toHaveBeenCalledOnce();
});

it("keeps download failures discoverable in the rail and retries only on request", async () => {
  const download = vi
    .fn<() => Promise<void>>()
    .mockRejectedValueOnce(new Error("network unavailable"))
    .mockResolvedValue(undefined);
  const data = {
    ...testData,
    updates: {
      check: async () => ({
        version: "0.4.0",
        notes: "",
        download,
        install: async () => {},
        close: async () => {},
      }),
      restart: async () => {},
    },
  };
  renderApp(data);
  fireEvent.click(await screen.findByRole("button", { name: "更新未完成 · v0.4.0" }));
  expect((await screen.findByRole("alert")).textContent).toContain("没能下载更新");
  expect(download).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole("button", { name: "重试下载" }));
  await screen.findByRole("button", { name: "重启更新" });
  expect(download).toHaveBeenCalledTimes(2);
});

it("opens the release compare link through the shell and explains a failed open without losing notes", async () => {
  const url = "https://github.com/example/catch/compare/v0.1.7-internal...v0.1.8-internal";
  const data = {
    ...testData,
    updates: {
      check: async () => ({
        version: "0.5.0",
        notes: `- 更新检查支持重试。\n\n[查看完整变更](${url})\n\n[危险](javascript:alert(1))`,
        download: async () => {},
        install: async () => {},
        close: async () => {},
      }),
      restart: async () => {},
    },
  };
  const api = createFakeApi(data);
  const open = vi
    .spyOn(api, "openExternalUrl")
    .mockRejectedValueOnce(new Error("browser unavailable"))
    .mockResolvedValue(undefined);
  renderApp(data, "zh", api);
  fireEvent.click(await screen.findByRole("button", { name: "设置，有未读更新" }));
  const link = await screen.findByRole("link", { name: "查看完整变更" });
  expect(link.getAttribute("href")).toBe(url);
  expect(screen.queryByRole("link", { name: "危险" })).toBeNull();
  fireEvent.click(link);
  await waitFor(() => expect(open).toHaveBeenCalledWith(url));
  expect((await screen.findByRole("alert")).textContent).toContain("没能打开链接");
  expect(screen.getByText("更新检查支持重试。")).toBeTruthy();
  expect(screen.queryByText("browser unavailable")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "详情" }));
  expect(await screen.findByText("browser unavailable")).toBeTruthy();
  fireEvent.click(link);
  await waitFor(() => expect(open).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
});
