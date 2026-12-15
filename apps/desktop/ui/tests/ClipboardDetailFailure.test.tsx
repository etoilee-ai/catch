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
import { expectTechnicalDetails, sentenceText } from "./support/technicalDetails";
import packets from "../../../../crates/chat/src/tests/data/detail-refresh-deltas.json";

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
  vi.useFakeTimers();
  const api = createFakeApi(testData);
  const detail = vi.spyOn(api, "chatDetail");
  const copy = vi.spyOn(api, "chatCopy");
  const client = new QueryClient();
  const scope = { agent: "claude-code", sessionId: "session", runtimeId: "runtime-1" };
  const load = conversationDetailReader(api, scope);
  const deltas = packets.scenarios["phase-delta-status"];
  let snapshot = applyChanges(undefined, deltas[0] as ChatDelta);
  const page = () => (
    <LocaleProvider systemLanguage="zh">
      <ApiProvider api={api}>
        <QueryClientProvider client={client}>
          <Transcript
            entries={snapshot.entries}
            agent={scope.agent}
            mode="all"
            ongoing={snapshot.phase === "running"}
            loadDetail={load}
            files={scope}
          />
        </QueryClientProvider>
      </ApiProvider>
    </LocaleProvider>
  );
  const view = render(page());
  const receive = (index: number) => {
    snapshot = applyChanges(snapshot, deltas[index] as ChatDelta);
    act(() => {
      view.rerender(page());
    });
  };
  const expand = () => fireEvent.click(screen.getByRole("button", { name: /展开完整输出|读取最新输出/ }));
  const clickCopy = () => fireEvent.click(screen.getByRole("button", { name: "复制（脱敏）" }));
  return { detail, copy, view, receive, expand, clickCopy };
}

it("keeps clipboard failure visible while ended-turn output converges and retry shares the current payload", async () => {
  const { detail, copy, view, receive, expand, clickCopy } = harness();
  const next = deferred();
  detail
    .mockResolvedValueOnce(chatDetail(body(0), { detail_format: "text" }))
    .mockReturnValueOnce(next.promise);
  copy.mockRejectedValueOnce(new Error("clipboard unavailable"));
  await act(async () => {
    expand();
  });
  const pre = view.container.querySelector(".message-text > pre");
  await act(async () => {
    clickCopy();
  });
  expect(sentenceText(screen.getByRole("alert"))).toBe("复制失败，请重试复制。");
  expectTechnicalDetails("clipboard unavailable");
  expect(detail).toHaveBeenCalledTimes(1);
  receive(1); // Actual ready phase arrives before the last output chunk.
  receive(2);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(300);
  });
  expect(detail).toHaveBeenCalledTimes(2);
  expect(view.container.querySelector(".message-text > pre")).toBe(pre);
  expect(pre?.textContent === body(0)).toBe(true);
  expect(sentenceText(screen.getByRole("alert"))).toBe("复制失败，请重试复制。");
  await act(async () => {
    next.resolve(body(1));
  });
  expect(pre?.textContent === body(1)).toBe(true);
  expect(sentenceText(screen.getByRole("alert"))).toBe("复制失败，请重试复制。");
  await act(async () => {
    clickCopy();
  });
  expect(copy.mock.lastCall?.[0] === body(1)).toBe(true);
  expect(detail).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole("alert")).toBeNull();
});

it("keeps the independent read failure gate when clipboard and automatic reads both fail", async () => {
  const { detail, copy, view, receive, expand, clickCopy } = harness();
  detail
    .mockResolvedValueOnce(chatDetail(body(0), { detail_format: "text" }))
    .mockRejectedValueOnce(new Error("detail unavailable"))
    .mockResolvedValueOnce(chatDetail(body(2), { detail_format: "text" }));
  copy.mockRejectedValueOnce(new Error("clipboard unavailable"));
  await act(async () => {
    expand();
  });
  await act(async () => {
    clickCopy();
  });
  receive(1);
  receive(2);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(300);
  });
  expect(detail).toHaveBeenCalledTimes(2);
  expect(sentenceText(screen.getByRole("alert"))).toBe("这次操作未能完成。请重试。\n复制失败，请重试复制。");
  expectTechnicalDetails("detail unavailable\nclipboard unavailable");
  await act(async () => {
    await vi.advanceTimersByTimeAsync(10000);
  });
  expect(detail).toHaveBeenCalledTimes(2);
  receive(3);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(2000);
  });
  expect(detail).toHaveBeenCalledTimes(3);
  expect(view.container.querySelector(".message-text > pre")?.textContent === body(2)).toBe(true);
  expect(sentenceText(screen.getByRole("alert"))).toBe("复制失败，请重试复制。");
  await act(async () => {
    clickCopy();
  });
  expect(detail).toHaveBeenCalledTimes(3);
  expect(copy.mock.lastCall?.[0] === body(2)).toBe(true);
  expect(screen.queryByRole("alert")).toBeNull();
});

it("does not discard a successfully read payload when its clipboard write fails", async () => {
  const { detail, copy, expand, clickCopy } = harness();
  detail.mockResolvedValue(chatDetail(body(0), { detail_format: "text" }));
  copy.mockRejectedValueOnce(new Error("clipboard unavailable"));
  await act(async () => {
    expand();
  });
  await act(async () => {
    clickCopy();
  });
  await act(async () => {
    clickCopy();
  });
  expect(detail).toHaveBeenCalledTimes(1);
  expect(copy.mock.lastCall?.[0] === body(0)).toBe(true);
  expect(screen.queryByRole("alert")).toBeNull();
});

it.each(["resolve", "reject"])(
  "ignores an older clipboard %s after a new explicit output read succeeds",
  async (outcome) => {
    const { detail, copy, view, receive, expand, clickCopy } = harness();
    const write = deferred();
    detail
      .mockResolvedValueOnce(chatDetail(body(0), { detail_format: "text" }))
      .mockResolvedValueOnce(chatDetail(body(1), { detail_format: "text" }));
    copy.mockImplementationOnce(async () => {
      await write.promise;
    });
    await act(async () => {
      expand();
    });
    clickCopy();
    receive(1);
    receive(2);
    await act(async () => {
      expand();
    });
    await act(async () => {
      if (outcome === "resolve") write.resolve("");
      else write.reject(new Error("retired clipboard failed"));
    });
    expect(view.container.querySelector(".message-text > pre")?.textContent === body(1)).toBe(true);
    expect(screen.queryByRole("alert")).toBeNull();
    await act(async () => {
      clickCopy();
    });
    expect(detail).toHaveBeenCalledTimes(2);
    expect(copy.mock.lastCall?.[0] === body(1)).toBe(true);
  },
);
