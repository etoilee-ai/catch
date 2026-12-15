import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { createRef } from "react";

import { ApiProvider, type ChatFilePreview } from "../src/api";
import { createFakeApi } from "./support/fakeApi";
import { FileReferencePreview } from "../src/features/projects/conversation/FileReferencePreview";
import { LocaleProvider } from "../src/lib/LocaleProvider";
import { testData } from "./fixture";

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
      this.dispatchEvent(new Event("close"));
    },
  });
});
afterEach(cleanup);
afterAll(() => {
  for (const [property, original] of [
    ["showModal", originalShow],
    ["close", originalClose],
  ] as const) {
    if (original) Object.defineProperty(HTMLDialogElement.prototype, property, original);
    else Reflect.deleteProperty(HTMLDialogElement.prototype, property);
  }
});

const oldUrl = "data:image/png;base64,AAAA";
const newUrl =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a48sAAAAASUVORK5CYII=";
const initial: ChatFilePreview = {
  path: "/tmp/scratchpad/view.png",
  text: "",
  first_line: 0,
  last_line: 0,
  truncated: false,
  requested: { path: "/tmp/scratchpad/view.png", line: null, column: null },
  location: "visible",
  image_data_url: oldUrl,
};

function inspect(first = initial, firstError?: unknown) {
  const api = createFakeApi(testData);
  let resolveRetry!: (value: ChatFilePreview) => void;
  let rejectRetry!: (reason: unknown) => void;
  const retryResult = new Promise<ChatFilePreview>((resolve, reject) => {
    resolveRetry = resolve;
    rejectRetry = reject;
  });
  const read = vi
    .spyOn(api, "chatReferencePreview")
    .mockImplementationOnce(() =>
      firstError === undefined ? Promise.resolve(first) : Promise.reject(firstError),
    )
    .mockImplementationOnce(() => retryResult);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const trigger = document.createElement("button");
  trigger.textContent = "reference";
  document.body.append(trigger);
  const view = render(
    <LocaleProvider systemLanguage="zh">
      <ApiProvider api={api}>
        <QueryClientProvider client={client}>
          <FileReferencePreview
            selection={{
              activation: "retry/1",
              scope: {
                agent: "codex",
                session_id: "references",
                runtime_id: null,
                branch_id: null,
                cwd: "/w",
              },
              entryId: "answer",
              reference: { target: initial.path, kind: "inline_code" },
              trigger,
            }}
            onClose={() => {}}
            fallback={createRef<HTMLDivElement>()}
          />
        </QueryClientProvider>
      </ApiProvider>
    </LocaleProvider>,
  );
  return { ...view, read, client, resolveRetry, rejectRetry, retryResult, trigger };
}

it.each([
  ["replacement", newUrl],
  ["same URL", oldUrl],
])("shows a successful %s after an old cached image errors during a delayed retry", async (_, url) => {
  const view = inspect();
  try {
    const image = await screen.findByRole("img", { name: "当前截图" });
    expect(image.getAttribute("src")).toBe(oldUrl);
    fireEvent.error(image);
    expect((await screen.findByRole("alert")).textContent).toContain("图片无法显示");
    const retry = screen.getByRole("button", { name: "重试" });
    retry.focus();
    fireEvent.click(retry);
    await waitFor(() => expect(view.read).toHaveBeenCalledTimes(2));
    expect(screen.getByRole("list", { name: "正在读取文件" }).getAttribute("aria-busy")).toBe("true");
    expect(screen.getByRole("status").textContent).toBe("正在读取文件");
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "关闭文件预览" }));
    expect(screen.queryByRole("img")).toBeNull();
    // A retired decode failure must never hide a later successful file response.
    fireEvent.error(screen.queryByRole("img", { name: "当前截图" }) ?? image);
    await act(async () => {
      view.resolveRetry({ ...initial, image_data_url: url });
      await view.retryResult;
    });
    await waitFor(() => {
      const state = view.client.getQueryCache().getAll()[0]?.state;
      expect(state?.status).toBe("success");
      expect((state?.data as ChatFilePreview)?.image_data_url).toBe(url);
    });
    await waitFor(() => expect(screen.getByRole("img", { name: "当前截图" }).getAttribute("src")).toBe(url));
    fireEvent.error(image);
    expect(screen.getByRole("img", { name: "当前截图" }).getAttribute("src")).toBe(url);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "关闭文件预览" }));
    expect(screen.queryByRole("alert")).toBeNull();
  } finally {
    view.unmount();
    view.client.clear();
    view.trigger.remove();
  }
});

it("reports a failed retry read and can recover on the next explicit retry", async () => {
  const view = inspect();
  try {
    fireEvent.error(await screen.findByRole("img", { name: "当前截图" }));
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    await waitFor(() => expect(view.read).toHaveBeenCalledTimes(2));
    await act(async () => {
      view.rejectRetry({ kind: "chat_reference", reason: { code: "missing_file" } });
      await view.retryResult.catch(() => {});
    });
    expect((await screen.findByRole("alert")).textContent).toContain("引用的文件已不存在");
    let resolveRecovery!: (value: ChatFilePreview) => void;
    let rejectRecovery!: (reason: unknown) => void;
    const recovery = new Promise<ChatFilePreview>((resolve, reject) => {
      resolveRecovery = resolve;
      rejectRecovery = reject;
    });
    view.read.mockImplementationOnce(() => recovery);
    const retry = screen.getByRole("button", { name: "重试" });
    retry.focus();
    fireEvent.click(retry);
    await waitFor(() => expect(view.read).toHaveBeenCalledTimes(3));
    expect(screen.getByRole("status").textContent).toBe("正在读取文件");
    expect(screen.getByRole("list", { name: "正在读取文件" }).getAttribute("aria-busy")).toBe("true");
    expect(screen.queryByRole("button", { name: "重试" })).toBeNull();
    expect(screen.queryByRole("img", { name: "当前截图" })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "关闭文件预览" }));
    await act(async () => {
      rejectRecovery({ kind: "chat_reference", reason: { code: "missing_file" } });
      await recovery.catch(() => {});
    });
    expect((await screen.findByRole("alert")).textContent).toContain("引用的文件已不存在");
    expect(screen.queryByRole("status")).toBeNull();
    const finalRead = new Promise<ChatFilePreview>((resolve) => {
      resolveRecovery = resolve;
    });
    view.read.mockImplementationOnce(() => finalRead);
    const nextRetry = screen.getByRole("button", { name: "重试" });
    nextRetry.focus();
    fireEvent.click(nextRetry);
    await waitFor(() => expect(view.read).toHaveBeenCalledTimes(4));
    expect(screen.getByRole("status").textContent).toBe("正在读取文件");
    expect(screen.queryByRole("button", { name: "重试" })).toBeNull();
    expect(screen.queryByRole("img", { name: "当前截图" })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "关闭文件预览" }));
    await act(async () => {
      resolveRecovery({ ...initial, image_data_url: newUrl });
      await finalRead;
    });
    expect((await screen.findByRole("img", { name: "当前截图" })).getAttribute("src")).toBe(newUrl);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "关闭文件预览" }));
    expect(view.read).toHaveBeenCalledTimes(4);
    fireEvent.error(screen.getByRole("img", { name: "当前截图" }));
    expect((await screen.findByRole("alert")).textContent).toContain("图片无法显示");
  } finally {
    view.unmount();
    view.client.clear();
    view.trigger.remove();
  }
});

it("keeps close and focus working during retry and retires the old completion", async () => {
  const old = inspect();
  fireEvent.error(await screen.findByRole("img", { name: "当前截图" }));
  fireEvent.click(screen.getByRole("button", { name: "重试" }));
  await waitFor(() => expect(old.read).toHaveBeenCalledTimes(2));
  fireEvent.click(screen.getByRole("button", { name: "关闭文件预览" }));
  expect(document.activeElement).toBe(old.trigger);
  old.unmount();
  const current = inspect({ ...initial, path: "/tmp/scratchpad/current.png", image_data_url: newUrl });
  try {
    expect((await screen.findByRole("img", { name: "当前截图" })).getAttribute("src")).toBe(newUrl);
    const currentClose = screen.getByRole("button", { name: "关闭文件预览" });
    currentClose.focus();
    await act(async () => {
      old.resolveRetry(initial);
      await old.retryResult;
    });
    expect(screen.getByRole("img", { name: "当前截图" }).getAttribute("src")).toBe(newUrl);
    expect(screen.getByText("/tmp/scratchpad/current.png")).toBeTruthy();
    expect(document.activeElement).toBe(currentClose);
    expect(current.read).toHaveBeenCalledTimes(1);
  } finally {
    current.unmount();
    current.client.clear();
    current.trigger.remove();
    old.client.clear();
    old.trigger.remove();
  }
});

it("keeps a successful image visible during an ordinary background refetch", async () => {
  const view = inspect({ ...initial, image_data_url: newUrl });
  try {
    const image = await screen.findByRole("img", { name: "当前截图" });
    let refresh!: Promise<void>;
    act(() => {
      refresh = view.client.refetchQueries();
    });
    await waitFor(() => expect(view.read).toHaveBeenCalledTimes(2));
    expect(screen.getByRole("img", { name: "当前截图" })).toBe(image);
    expect(screen.queryByRole("list", { name: "正在读取文件" })).toBeNull();
    expect(screen.queryByRole("button", { name: "重试" })).toBeNull();
    await act(async () => {
      view.resolveRetry({ ...initial, image_data_url: newUrl });
      await refresh;
    });
    expect(screen.getByRole("img", { name: "当前截图" })).toBe(image);
  } finally {
    view.unmount();
    view.client.clear();
    view.trigger.remove();
  }
});

it("shows waiting when a failed initial read retries without cached image data", async () => {
  const failure = { kind: "chat_reference", reason: { code: "missing_file" } };
  const view = inspect(initial, failure);
  try {
    expect((await screen.findByRole("alert")).textContent).toContain("引用的文件已不存在");
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    await waitFor(() => expect(view.read).toHaveBeenCalledTimes(2));
    expect(screen.getByRole("status").textContent).toBe("正在读取文件");
    expect(screen.queryByRole("button", { name: "重试" })).toBeNull();
    expect(screen.queryByRole("img")).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "关闭文件预览" }));
    await act(async () => {
      view.rejectRetry(failure);
      await view.retryResult.catch(() => {});
    });
    expect((await screen.findByRole("alert")).textContent).toContain("引用的文件已不存在");
    expect(screen.queryByRole("status")).toBeNull();
    view.read.mockResolvedValueOnce({ ...initial, image_data_url: newUrl });
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    expect((await screen.findByRole("img", { name: "当前截图" })).getAttribute("src")).toBe(newUrl);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "关闭文件预览" }));
  } finally {
    view.unmount();
    view.client.clear();
    view.trigger.remove();
  }
});
