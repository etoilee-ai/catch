import { chatDetail } from "./support/chatDetail";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ApiProvider, type ChatDelta } from "../src/api";
import { createFakeApi } from "./support/fakeApi";
import { LocaleProvider } from "../src/lib/LocaleProvider";
import { Transcript } from "../src/features/projects/conversation/Transcript";
import { conversationDetailReader } from "../src/features/projects/conversation/conversationReadModel";
import { applyChanges } from "../src/features/projects/conversation/updates";
import { testData } from "./fixture";
import packets from "../../../../crates/chat/src/tests/data/detail-refresh-deltas.json";
import { sentenceText } from "./support/technicalDetails";

vi.mock("../src/features/projects/conversation/useTranscriptVirtualizer", () => ({
  useTranscriptVirtualizer: (_scroll: unknown, entries: { id: string }[]) => ({
    rows: entries.map((entry, index) => ({ key: entry.id, index, start: 0 })),
    entries,
    total: 100,
    showJump: false,
    measure: () => {},
    scrollToEnd: () => {},
    pauseFollowing: () => {},
    cancelNavigation: () => {},
  }),
}));
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});
const frames = packets.scenarios["delta-status-phase"]
  .slice(0, 6)
  .reduce<ReturnType<typeof applyChanges>[]>((all, packet) => {
    all.push(applyChanges(all.at(-1), packet as ChatDelta));
    return all;
  }, []);
const body = (index: number) =>
  "L".repeat(10 * 1024 * 1024) + "\r\n🌿BASE" + ("d".repeat(10 * 1024) + "🌿\r\n").repeat(index);
function deferred() {
  let resolve!: (text: string) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<string>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return {
    promise: promise.then((text) => chatDetail(text, { detail_format: "text" })),
    resolve,
    reject,
  };
}
function harness() {
  const api = createFakeApi(testData);
  const detail = vi.spyOn(api, "chatDetail");
  const copied = vi.spyOn(api, "chatCopy");
  const client = new QueryClient();
  const page = (index: number, runtimeId = "runtime-1", ongoing = true) => {
    const scope = { agent: frames[0]!.agent, sessionId: "session", runtimeId };
    return (
      <LocaleProvider systemLanguage="zh">
        <ApiProvider api={api}>
          <QueryClientProvider client={client}>
            <Transcript
              entries={frames[index]!.entries}
              agent={scope.agent}
              mode="all"
              ongoing={ongoing}
              loadDetail={conversationDetailReader(api, scope)}
              files={scope}
            />
          </QueryClientProvider>
        </ApiProvider>
      </LocaleProvider>
    );
  };
  const click = () => fireEvent.click(screen.getByRole("button", { name: /展开完整输出|读取最新输出/ }));
  return { api, detail, copied, page, click };
}

it.each([
  { refresh: false, outcome: "resolve" },
  { refresh: false, outcome: "reject" },
  { refresh: true, outcome: "resolve" },
  { refresh: true, outcome: "reject" },
])("explains a superseded explicit read: refresh=$refresh outcome=$outcome", async ({ refresh, outcome }) => {
  vi.useFakeTimers();
  const { detail, page, click } = harness();
  const pending = deferred();
  if (refresh) detail.mockResolvedValueOnce(chatDetail(body(0), { detail_format: "text" }));
  detail
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValueOnce(chatDetail(body(4), { detail_format: "text" }))
    .mockResolvedValueOnce(chatDetail(body(5), { detail_format: "text" }));
  const view = render(page(0));
  if (refresh) {
    await act(async () => {
      click();
    });
    act(() => {
      view.rerender(page(1));
    });
  }
  click();
  act(() => {
    view.rerender(page(2));
  });
  expect(screen.getByRole("status", { name: "正在读取输出" }).textContent).toBe("正在读取…");
  expect(screen.getByRole("button", { name: /展开完整输出|读取最新输出/ }).hasAttribute("disabled")).toBe(
    false,
  );
  act(() => {
    view.rerender(page(2, "runtime-1", false));
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(2000);
  });
  expect(detail).toHaveBeenCalledTimes(refresh ? 2 : 1);
  await act(async () => {
    if (outcome === "resolve") pending.resolve(body(refresh ? 1 : 0));
    else pending.reject(new Error("previous read failed"));
  });
  expect(screen.getByRole("alert").textContent).toContain("输出已更新，请重试读取最新输出");
  act(() => {
    view.rerender(page(3, "runtime-1", false));
  });
  act(() => {
    view.rerender(page(4, "runtime-1", false));
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(10000);
  });
  expect(screen.getByRole("alert").textContent).toContain("输出已更新，请重试读取最新输出");
  expect(detail).toHaveBeenCalledTimes(refresh ? 2 : 1);
  expect(
    view.container.querySelector(".message-text > pre")?.textContent ===
      (refresh ? body(0) : frames[4]!.entries[0]!.text),
  ).toBe(true);
  await act(async () => {
    click();
  });
  expect(view.container.querySelector(".message-text > pre")?.textContent === body(4)).toBe(true);
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.queryByRole("status", { name: "正在读取输出" })).toBeNull();
  expect(detail).toHaveBeenCalledTimes(refresh ? 3 : 2);
  act(() => {
    view.rerender(page(5, "runtime-1", false));
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(2000);
  });
  expect(view.container.querySelector(".message-text > pre")?.textContent === body(5)).toBe(true);
  expect(detail).toHaveBeenCalledTimes(refresh ? 4 : 3);
});

it.each([
  { outcome: "resolve", replacement: "pending", action: "load" },
  { outcome: "reject", replacement: "pending", action: "load" },
  { outcome: "resolve", replacement: "success", action: "load" },
  { outcome: "reject", replacement: "success", action: "load" },
  { outcome: "resolve", replacement: "pending", action: "copy" },
  { outcome: "reject", replacement: "success", action: "copy" },
])("old $outcome cannot replace newer $action $replacement", async ({ outcome, replacement, action }) => {
  const { detail, copied, page, click } = harness();
  const a = deferred(),
    b = deferred();
  detail.mockReturnValueOnce(a.promise).mockReturnValueOnce(b.promise);
  const view = render(page(0));
  click();
  view.rerender(page(1));
  if (action === "load") click();
  else fireEvent.click(screen.getByRole("button", { name: "复制（脱敏）" }));
  if (replacement === "success")
    await act(async () => {
      b.resolve(body(1));
    });
  await act(async () => {
    if (outcome === "resolve") a.resolve(body(0));
    else a.reject(new Error("retired"));
  });
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.queryByRole("status", { name: "正在读取输出" }) !== null).toBe(replacement === "pending");
  await act(async () => {
    b.resolve(body(1));
  });
  expect(view.container.querySelector(".message-text > pre")?.textContent === body(1)).toBe(true);
  expect(screen.queryByRole("alert")).toBeNull();
  expect(detail).toHaveBeenCalledTimes(2);
  expect(action !== "copy" || copied.mock.lastCall?.[0] === body(1)).toBe(true);
});

it("retires pending and changed feedback immediately when the reader route changes", async () => {
  const { detail, page, click } = harness();
  const a = deferred();
  detail.mockReturnValueOnce(a.promise).mockResolvedValueOnce(chatDetail(body(1), { detail_format: "text" }));
  const view = render(page(0));
  click();
  view.rerender(page(1));
  await act(async () => {
    a.resolve(body(0));
  });
  expect(screen.getByRole("alert")).toBeTruthy();
  await act(async () => {
    view.rerender(page(1, "runtime-2"));
  });
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.queryByRole("status", { name: "正在读取输出" })).toBeNull();
  expect(view.container.querySelector(".message-text > pre")?.textContent === body(1)).toBe(true);
});

it("a pending earlier route cannot restore feedback after route retirement and return", async () => {
  const { detail, page, click } = harness();
  const a = deferred(),
    b = deferred();
  detail
    .mockReturnValueOnce(a.promise)
    .mockReturnValueOnce(b.promise)
    .mockResolvedValueOnce(chatDetail(body(1), { detail_format: "text" }));
  const view = render(page(0));
  click();
  view.rerender(page(1, "runtime-2"));
  await act(async () => {
    a.reject(new Error("retired route failed"));
  });
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByRole("status", { name: "正在读取输出" })).toBeTruthy();
  await act(async () => {
    b.resolve(body(1));
  });
  await act(async () => {
    view.rerender(page(1));
  });
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.queryByRole("status", { name: "正在读取输出" })).toBeNull();
  expect(view.container.querySelector(".message-text > pre")?.textContent === body(1)).toBe(true);
});

it.each(["resolve", "reject"])(
  "an older automatic %s cannot take feedback from a newer explicit read",
  async (outcome) => {
    vi.useFakeTimers();
    const { detail, page, click } = harness();
    const automatic = deferred(),
      explicit = deferred();
    detail
      .mockResolvedValueOnce(chatDetail(body(0), { detail_format: "text" }))
      .mockReturnValueOnce(automatic.promise)
      .mockReturnValueOnce(explicit.promise)
      .mockResolvedValueOnce(chatDetail(body(3), { detail_format: "text" }));
    const view = render(page(0));
    await act(async () => {
      click();
    });
    act(() => {
      view.rerender(page(1, "runtime-1", false));
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    expect(detail).toHaveBeenCalledTimes(2);
    act(() => {
      view.rerender(page(2, "runtime-1", false));
    });
    click();
    await act(async () => {
      if (outcome === "resolve") automatic.resolve(body(1));
      else automatic.reject(new Error("old automatic read failed"));
    });
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("status", { name: "正在读取输出" })).toBeTruthy();
    await act(async () => {
      explicit.resolve(body(2));
    });
    expect(view.container.querySelector(".message-text > pre")?.textContent === body(2)).toBe(true);
    expect(screen.queryByRole("alert")).toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10000);
    });
    expect(detail).toHaveBeenCalledTimes(3);
    act(() => {
      view.rerender(page(3, "runtime-1", false));
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(view.container.querySelector(".message-text > pre")?.textContent === body(3)).toBe(true);
    expect(detail).toHaveBeenCalledTimes(4);
  },
);

it.each(["resolve", "reject"])(
  "retires an obsolete automatic %s and converges to the final real SDK frame without another click",
  async (outcome) => {
    vi.useFakeTimers();
    const api = createFakeApi(testData);
    const automatic = deferred();
    const detail = vi
      .spyOn(api, "chatDetail")
      .mockResolvedValueOnce(chatDetail(body(0), { detail_format: "text" }))
      .mockReturnValueOnce(automatic.promise)
      .mockResolvedValueOnce(chatDetail(body(5), { detail_format: "text" }));
    const client = new QueryClient();
    const scope = { agent: frames[0]!.agent, sessionId: "session", runtimeId: "runtime-1" };
    const load = conversationDetailReader(api, scope);
    let snapshot: ReturnType<typeof applyChanges> | undefined;
    const page = () => (
      <LocaleProvider systemLanguage="zh">
        <ApiProvider api={api}>
          <QueryClientProvider client={client}>
            <Transcript
              entries={snapshot!.entries}
              agent={scope.agent}
              mode="all"
              ongoing={snapshot!.phase === "running"}
              loadDetail={load}
              files={scope}
            />
          </QueryClientProvider>
        </ApiProvider>
      </LocaleProvider>
    );
    const deltas = packets.scenarios["phase-delta-status"];
    snapshot = applyChanges(snapshot, deltas[0] as ChatDelta);
    const view = render(page());
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "展开完整输出" }));
    });
    for (let index = 1; index <= 2; index++) {
      snapshot = applyChanges(snapshot, deltas[index] as ChatDelta);
      act(() => {
        view.rerender(page());
      });
    }
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    expect(detail).toHaveBeenCalledTimes(2);
    for (let index = 3; index <= 6; index++) {
      snapshot = applyChanges(snapshot, deltas[index] as ChatDelta);
      act(() => {
        view.rerender(page());
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2000);
      });
    }
    // A pending automatic transfer stays singular, even after enough time for several byte quotas.
    expect(detail).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("alert")).toBeNull();
    await act(async () => {
      if (outcome === "resolve") automatic.resolve(body(1));
      else automatic.reject(new Error("obsolete automatic read failed"));
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10000);
    });
    expect(detail).toHaveBeenCalledTimes(3);
    expect(detail.mock.lastCall?.[2]).toBe(snapshot!.entries[0]!.detail_revision);
    expect(view.container.querySelector(".message-text > pre")?.textContent === body(5)).toBe(true);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByText(/当前显示上次读取的输出/)).toBeNull();
  },
);

it("does not retry a current automatic failure in a loop, then retires it for the next version", async () => {
  vi.useFakeTimers();
  const { detail, page, click } = harness();
  detail
    .mockResolvedValueOnce(chatDetail(body(0), { detail_format: "text" }))
    .mockRejectedValueOnce(new Error("current automatic read failed"))
    .mockResolvedValueOnce(chatDetail(body(2), { detail_format: "text" }));
  const view = render(page(0));
  await act(async () => {
    click();
  });
  act(() => {
    view.rerender(page(1, "runtime-1", false));
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(300);
  });
  expect(sentenceText(screen.getByRole("alert"))).toBe("这次操作未能完成。请重试。");
  await act(async () => {
    await vi.advanceTimersByTimeAsync(10000);
  });
  expect(detail).toHaveBeenCalledTimes(2);
  act(() => {
    view.rerender(page(2, "runtime-1", false));
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(2000);
  });
  expect(detail).toHaveBeenCalledTimes(3);
  expect(view.container.querySelector(".message-text > pre")?.textContent === body(2)).toBe(true);
  expect(screen.queryByRole("alert")).toBeNull();
});
