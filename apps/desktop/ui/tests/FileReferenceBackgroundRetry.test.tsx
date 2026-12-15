import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { createRef, Fragment, StrictMode } from "react";

import { ApiProvider, type ChatFilePreview } from "../src/api";
import { createFakeApi } from "./support/fakeApi";
import { FileReferencePreview } from "../src/features/projects/conversation/FileReferencePreview";
import { LocaleProvider } from "../src/lib/LocaleProvider";
import { refreshAfter } from "../src/queries/changes";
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

const image =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a48sAAAAASUVORK5CYII=";
const preview: ChatFilePreview = {
  path: "/tmp/scratchpad/view.png",
  text: "",
  first_line: 0,
  last_line: 0,
  truncated: false,
  requested: { path: "/tmp/scratchpad/view.png", line: null, column: null },
  location: "visible",
  image_data_url: image,
};
const missing = { kind: "chat_reference", reason: { code: "missing_file" } };
const denied = { kind: "chat_reference", reason: { code: "outside_scope" } };

function reading() {
  let resolve!: (value: ChatFilePreview) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<ChatFilePreview>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

function inspect(first: ChatFilePreview | null = preview, strict = false) {
  const api = createFakeApi(testData);
  const read = vi.spyOn(api, "chatReferencePreview").mockResolvedValue(first ?? preview);
  if (!first) read.mockRejectedValueOnce(missing);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const trigger = document.createElement("button");
  document.body.append(trigger);
  const view = render(
    <LocaleProvider systemLanguage="zh">
      <ApiProvider api={api}>
        <QueryClientProvider client={client}>
          <FileReferencePreview
            selection={{
              activation: "background/1",
              scope: {
                agent: "codex",
                session_id: "references",
                runtime_id: null,
                branch_id: null,
                cwd: "/w",
              },
              entryId: "answer",
              reference: { target: preview.path, kind: "inline_code" },
              trigger,
            }}
            onClose={() => {}}
            fallback={createRef<HTMLDivElement>()}
          />
        </QueryClientProvider>
      </ApiProvider>
    </LocaleProvider>,
    { wrapper: strict ? StrictMode : Fragment },
  );
  const dispose = () => {
    view.unmount();
    client.clear();
    trigger.remove();
  };
  return { ...view, read, client, trigger, dispose };
}
type Inspector = ReturnType<typeof inspect>;

function sync(view: Inspector, data = false) {
  let refresh!: Promise<void>;
  act(() => {
    refresh = refreshAfter(view.client, {
      sync: !data,
      data,
      edits: false,
      chats: false,
      watch: false,
      bodies: false,
    });
  });
  return refresh;
}

function nextRead(view: Inspector) {
  const next = reading();
  view.read.mockImplementationOnce(() => next.promise);
  return next;
}

async function failed(cached: boolean, strict = false) {
  const view = inspect(cached ? preview : null, strict);
  let calls = view.read.mock.calls.length;
  if (cached) {
    await screen.findByRole("img", { name: "当前截图" });
    const rejected = nextRead(view);
    calls = view.read.mock.calls.length + 1;
    const refresh = sync(view, true);
    await act(async () => {
      rejected.reject(missing);
      await refresh;
    });
  }
  const alert = await screen.findByRole("alert");
  expect(view.read).toHaveBeenCalledTimes(calls);
  const retry = screen.getByRole("button", { name: "重试" });
  retry.focus();
  return { ...view, alert, retry };
}

it.each([
  ["cached", true, false],
  ["no cached data", false, false],
  ["StrictMode", true, true],
] as const)(
  "preserves background error DOM/focus through rejection and same-value success: %s",
  async (_, cached, strict) => {
    const view = await failed(cached, strict);
    try {
      const rejected = nextRead(view);
      const calls = view.read.mock.calls.length;
      const first = sync(view);
      await waitFor(() => expect(view.read).toHaveBeenCalledTimes(calls + 1));
      expect(screen.getByRole("alert")).toBe(view.alert);
      expect(screen.getByRole("button", { name: "重试" })).toBe(view.retry);
      expect(document.activeElement).toBe(view.retry);
      expect(screen.queryByRole("list", { name: "正在读取文件" })).toBeNull();
      await act(async () => {
        rejected.reject(denied);
        await first;
      });
      await waitFor(() => expect(screen.getByRole("alert").textContent).not.toContain("引用的文件已不存在"));
      expect(screen.getByRole("button", { name: "重试" })).toBe(view.retry);
      expect(document.activeElement).toBe(view.retry);
      const recovered = nextRead(view);
      const second = sync(view);
      await waitFor(() => expect(view.read).toHaveBeenCalledTimes(calls + 2));
      expect(screen.getByRole("alert")).toBe(view.alert);
      expect(screen.getByRole("button", { name: "重试" })).toBe(view.retry);
      expect(document.activeElement).toBe(view.retry);
      expect(screen.queryByRole("list", { name: "正在读取文件" })).toBeNull();
      await act(async () => {
        recovered.resolve(preview);
        await second;
      });
      expect((await screen.findByRole("img", { name: "当前截图" })).getAttribute("src")).toBe(image);
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "关闭文件预览" }));
    } finally {
      view.dispose();
    }
  },
);

it("does not move focus again when the user moved to the retained close control", async () => {
  const view = await failed(true);
  try {
    const next = nextRead(view);
    const refresh = sync(view);
    await waitFor(() => expect(view.read).toHaveBeenCalledTimes(3));
    const close = screen.getByRole("button", { name: "关闭文件预览" });
    close.focus();
    const focus = vi.spyOn(close, "focus");
    await act(async () => {
      next.resolve(preview);
      await refresh;
    });
    await screen.findByRole("img", { name: "当前截图" });
    expect(document.activeElement).toBe(close);
    expect(focus).not.toHaveBeenCalled();
  } finally {
    view.dispose();
  }
});

it.each(["success", "failure"])(
  "explicit retry adopts a background read without another IPC: %s",
  async (outcome) => {
    const view = await failed(true);
    try {
      const next = nextRead(view);
      const refresh = sync(view);
      await waitFor(() => expect(view.read).toHaveBeenCalledTimes(3));
      fireEvent.click(view.retry);
      expect(screen.getByRole("status").textContent).toBe("正在读取文件");
      expect(screen.queryByRole("button", { name: "重试" })).toBeNull();
      expect(screen.queryByRole("img")).toBeNull();
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "关闭文件预览" }));
      expect(view.read).toHaveBeenCalledTimes(3);
      await act(async () => {
        if (outcome === "success") next.resolve(preview);
        else next.reject(missing);
        await refresh;
      });
      if (outcome === "success") await screen.findByRole("img", { name: "当前截图" });
      else await screen.findByRole("alert");
      expect(view.read).toHaveBeenCalledTimes(3);
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "关闭文件预览" }));
    } finally {
      view.dispose();
    }
  },
);

it("retains a decode-error control through background failure and recovers a replacement image", async () => {
  const view = inspect({ ...preview, image_data_url: "data:image/png;base64,AAAA" });
  try {
    fireEvent.error(await screen.findByRole("img", { name: "当前截图" }));
    const retry = screen.getByRole("button", { name: "重试" });
    retry.focus();
    const rejected = nextRead(view);
    const first = sync(view, true);
    await waitFor(() => expect(view.read).toHaveBeenCalledTimes(2));
    expect(screen.getByRole("button", { name: "重试" })).toBe(retry);
    expect(document.activeElement).toBe(retry);
    await act(async () => {
      rejected.reject(missing);
      await first;
    });
    expect(screen.getByRole("button", { name: "重试" })).toBe(retry);
    const recovered = nextRead(view);
    const second = sync(view);
    await waitFor(() => expect(view.read).toHaveBeenCalledTimes(3));
    expect(screen.getByRole("button", { name: "重试" })).toBe(retry);
    expect(document.activeElement).toBe(retry);
    await act(async () => {
      recovered.resolve(preview);
      await second;
    });
    expect((await screen.findByRole("img", { name: "当前截图" })).getAttribute("src")).toBe(image);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "关闭文件预览" }));
  } finally {
    view.dispose();
  }
});

it.each(["close", "scope"])(
  "retires focused settled errors without stealing a new inspector's focus: %s",
  async (retirement) => {
    const old = await failed(true);
    const next = nextRead(old);
    const refresh = sync(old);
    await waitFor(() => expect(old.read).toHaveBeenCalledTimes(3));
    const oldClose = screen.getByRole("button", { name: "关闭文件预览" });
    const oldFocus = vi.spyOn(oldClose, "focus");
    if (retirement === "close") fireEvent.click(oldClose);
    old.unmount();
    expect(oldFocus).not.toHaveBeenCalled();
    const current = inspect();
    try {
      await screen.findByRole("img", { name: "当前截图" });
      const close = screen.getByRole("button", { name: "关闭文件预览" });
      close.focus();
      await act(async () => {
        next.resolve(preview);
        await refresh;
      });
      expect(document.activeElement).toBe(close);
      expect(oldFocus).not.toHaveBeenCalled();
      expect(current.read).toHaveBeenCalledTimes(1);
    } finally {
      current.dispose();
      old.dispose();
    }
  },
);
