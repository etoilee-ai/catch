import { detailReader } from "./support/chatDetail";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ApiProvider, type ChatEntry, type ChatDelta, type ChatSnapshot } from "../src/api";
import { createFakeApi } from "./support/fakeApi";
import { LocaleProvider } from "../src/lib/LocaleProvider";
import { Transcript } from "../src/features/projects/conversation/Transcript";
import { testData } from "./fixture";
import packets from "../../../../crates/chat/src/tests/data/presentation-deltas.json";
import { conversationDetailReader } from "../src/features/projects/conversation/conversationReadModel";
import { applyChanges } from "../src/features/projects/conversation/updates";
import { sentenceText } from "./support/technicalDetails";

const frames: ChatSnapshot[] = [];
for (const packet of packets.tools) frames.push(applyChanges(frames.at(-1), packet as ChatDelta));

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

function harness() {
  const api = createFakeApi(testData);
  const copy = vi.spyOn(api, "chatCopy");
  const load = vi.fn<(id: string, expectedRevision?: string) => Promise<string>>();
  const client = new QueryClient();
  const page = (
    entry: ChatEntry,
    runtimeId = "r1",
    sessionId = "s1",
    branchId?: string,
    agent = "claude-code",
    ongoing = true,
  ) => (
    <LocaleProvider systemLanguage="zh">
      <ApiProvider api={api}>
        <QueryClientProvider client={client}>
          <Transcript
            entries={[entry]}
            agent={agent}
            mode="all"
            ongoing={ongoing}
            loadDetail={detailReader(load, entry)}
            files={{ agent, sessionId, runtimeId, branchId }}
          />
        </QueryClientProvider>
      </ApiProvider>
    </LocaleProvider>
  );
  return { api, copy, load, page };
}
const tool: ChatEntry = {
  id: "tool-same",
  kind: "tool",
  title: "Run command",
  text: "界".repeat(2000),
  status: "in_progress",
  detail_bytes: 6001,
  detail_format: "text",
  unavailable_bytes: 0,
  paths: [],
  at: null,
  preview_truncated: true,
  detail_revision: "1",
};

it.each(["中文", "🌿", "short structured body"])("does not infer a cut from bytes for %s", (text) => {
  const { page } = harness();
  render(page({ ...tool, text, detail_bytes: 100, preview_truncated: false }));
  expect(screen.queryByText(/显示末尾部分/)).toBeNull();
});

it("invalidates equal-size equal-tail full output and copy without remounting open tools", async () => {
  const { load, copy, page } = harness();
  const a = "A" + "界".repeat(2000),
    b = "B" + "界".repeat(2000);
  load.mockResolvedValueOnce(a).mockResolvedValueOnce(b);
  const view = render(page(frames[1]!.entries[0]!));
  fireEvent.click(screen.getByRole("button", { name: "展开完整输出" }));
  await waitFor(() => expect(view.container.querySelector(".message-text > pre")?.textContent).toBe(a));
  const details = view.container.querySelector("details.message-tool");
  const copyButton = screen.getByRole("button", { name: "复制（脱敏）" });
  copyButton.focus();
  view.rerender(page(frames[2]!.entries[0]!));
  expect(document.activeElement).toBe(copyButton);
  expect(load).toHaveBeenCalledTimes(1);
  view.rerender(page(frames[3]!.entries[0]!));
  fireEvent.click(copyButton);
  await waitFor(() => expect(copy).toHaveBeenLastCalledWith(b));
  await waitFor(() => expect(view.container.querySelector(".message-text > pre")?.textContent).toBe(b));
  expect(load).toHaveBeenCalledTimes(2);
  expect(view.container.querySelector("details.message-tool")).toBe(details);
  expect(document.activeElement).toBe(copyButton);
});

it.each(["runtime", "session", "branch", "agent"])(
  "scopes loaded output to the %s reader route",
  async (route) => {
    const { load, copy, page } = harness();
    load.mockResolvedValueOnce("reader A").mockResolvedValueOnce("reader B");
    const view = render(page(tool));
    fireEvent.click(screen.getByRole("button", { name: "展开完整输出" }));
    expect(await screen.findByText("reader A")).toBeTruthy();
    view.rerender(
      page(
        tool,
        route === "runtime" ? "r2" : "r1",
        route === "session" ? "s2" : "s1",
        route === "branch" ? "child" : undefined,
        route === "agent" ? "codex" : "claude-code",
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: "复制（脱敏）" }));
    await waitFor(() => expect(copy).toHaveBeenLastCalledWith("reader B"));
    expect(load).toHaveBeenCalledTimes(2);
  },
);

it("shares copy-before-expansion reads once per real reducer version", async () => {
  const { load, copy, page } = harness();
  load.mockResolvedValueOnce("A" + "界".repeat(2000)).mockResolvedValueOnce("B" + "界".repeat(2000));
  const view = render(page(frames[1]!.entries[0]!));
  fireEvent.click(screen.getByRole("button", { name: "复制（脱敏）" }));
  await waitFor(() => expect(copy).toHaveBeenLastCalledWith("A" + "界".repeat(2000)));
  view.rerender(page(frames[3]!.entries[0]!));
  fireEvent.click(screen.getByRole("button", { name: "复制（脱敏）" }));
  await waitFor(() => expect(copy).toHaveBeenLastCalledWith("B" + "界".repeat(2000)));
  fireEvent.click(screen.getByRole("button", { name: "展开完整输出" }));
  await waitFor(() =>
    expect(view.container.querySelector(".message-text > pre")?.textContent).toBe("B" + "界".repeat(2000)),
  );
  expect(load).toHaveBeenCalledTimes(2);
});

it("does not expose or copy a stale in-flight response after the body changes", async () => {
  const { load, copy, page } = harness();
  let resolveA!: (text: string) => void;
  let resolveB!: (text: string) => void;
  load
    .mockReturnValueOnce(
      new Promise((resolve) => {
        resolveA = resolve;
      }),
    )
    .mockReturnValueOnce(
      new Promise((resolve) => {
        resolveB = resolve;
      }),
    );
  const view = render(page(frames[1]!.entries[0]!));
  fireEvent.click(screen.getByRole("button", { name: "展开完整输出" }));
  fireEvent.click(screen.getByRole("button", { name: "复制（脱敏）" }));
  view.rerender(page(frames[3]!.entries[0]!));
  resolveA("A" + "界".repeat(2000));
  await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
  expect(copy).not.toHaveBeenCalled();
  expect(view.container.querySelector(".message-text > pre")?.textContent).toBe("界".repeat(2000));
  resolveB("B" + "界".repeat(2000));
  await waitFor(() => expect(copy).toHaveBeenLastCalledWith("B" + "界".repeat(2000)));
  await waitFor(() =>
    expect(view.container.querySelector(".message-text > pre")?.textContent).toBe("B" + "界".repeat(2000)),
  );
});

it("retries a failed copy read instead of retaining its rejected promise", async () => {
  const { load, copy, page } = harness();
  load.mockRejectedValueOnce(new Error("read failed")).mockResolvedValueOnce("current output");
  render(page(tool));
  fireEvent.click(screen.getByRole("button", { name: "复制（脱敏）" }));
  expect(sentenceText(await screen.findByRole("alert"))).toBe("这次操作未能完成。请重试。");
  fireEvent.click(screen.getByRole("button", { name: "复制（脱敏）" }));
  await waitFor(() => expect(copy).toHaveBeenLastCalledWith("current output"));
  expect(load).toHaveBeenCalledTimes(2);
});

it("rejects a newer core body while the UI metadata still describes the previous version", async () => {
  const { load, copy, page } = harness();
  const stale = frames[1]!.entries[0]!;
  expect(stale.detail_revision).not.toBe(frames[3]!.entries[0]!.detail_revision);
  // catch-chat holds frames[3]'s body and refuses a read of the revision the UI still shows.
  const api = createFakeApi(testData, {
    chatDetail: async () => {
      throw { kind: "chat_detail_changed" };
    },
  });
  const read = conversationDetailReader(api, {
    agent: frames[1]!.agent,
    sessionId: "session",
    runtimeId: "runtime-1",
  });
  load.mockImplementation(async (...args) => (await read(...args)).raw);
  render(page(stale));
  fireEvent.click(screen.getByRole("button", { name: "复制（脱敏）" }));
  await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("输出已更新"));
  expect(api.callsOf("chatDetail")).toEqual([["runtime-1", stale.id, stale.detail_revision]]);
  expect(copy).not.toHaveBeenCalled();
});

it("keeps snapshot-consistent cached copy until newer metadata is delivered", async () => {
  const { load, copy, page } = harness();
  load.mockResolvedValueOnce("A" + "界".repeat(2000));
  render(page(frames[1]!.entries[0]!));
  fireEvent.click(screen.getByRole("button", { name: "展开完整输出" }));
  await waitFor(() => expect(load).toHaveBeenCalledTimes(1));
  await screen.findByText("A" + "界".repeat(2000));
  // A provider may have moved on, but without its metadata the visible/cached version is still A.
  fireEvent.click(screen.getByRole("button", { name: "复制（脱敏）" }));
  await waitFor(() => expect(copy).toHaveBeenLastCalledWith("A" + "界".repeat(2000)));
  expect(load).toHaveBeenCalledTimes(1);
});

it("ignores a late response from an earlier runtime with the same entry and revision", async () => {
  const { load, copy, page } = harness();
  let resolveA!: (text: string) => void;
  load
    .mockReturnValueOnce(
      new Promise((resolve) => {
        resolveA = resolve;
      }),
    )
    .mockResolvedValueOnce("runtime B");
  const view = render(page(tool));
  fireEvent.click(screen.getByRole("button", { name: "展开完整输出" }));
  view.rerender(page(tool, "r2"));
  expect(await screen.findByText("runtime B")).toBeTruthy();
  resolveA("runtime A");
  await waitFor(() =>
    expect(view.container.querySelector(".message-text > pre")?.textContent).toBe("runtime B"),
  );
  fireEvent.click(screen.getByRole("button", { name: "复制（脱敏）" }));
  await waitFor(() => expect(copy).toHaveBeenLastCalledWith("runtime B"));
  expect(load).toHaveBeenCalledTimes(2);
});

it("retains the loaded body's format until explicit current-version copy refreshes the display", async () => {
  const { load, copy, page } = harness();
  const literal = '[{"type":"text","text":"literal stays literal"}]';
  load.mockResolvedValueOnce(literal).mockResolvedValueOnce('[{"type":"text","text":"new readable"}]');
  const view = render(page(tool));
  fireEvent.click(screen.getByRole("button", { name: "展开完整输出" }));
  await screen.findByText(literal);
  const pre = view.container.querySelector(".message-text > pre");
  view.rerender(page({ ...tool, detail_revision: "2", detail_format: undefined }));
  expect(view.container.querySelector(".message-text > pre")).toBe(pre);
  expect(pre?.textContent).toBe(literal);
  expect(screen.getByText(/当前显示上次读取的输出/)).toBeTruthy();
  expect(load).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole("button", { name: "复制（脱敏）" }));
  await waitFor(() => expect(copy).toHaveBeenLastCalledWith("new readable"));
  expect(await screen.findByText("new readable")).toBeTruthy();
  expect(screen.queryByText(/当前显示上次读取的输出/)).toBeNull();
});

it("stops copy after one newer revision instead of chasing an unbounded stream", async () => {
  const { load, copy, page } = harness();
  let resolveA!: (text: string) => void;
  let resolveB!: (text: string) => void;
  load
    .mockReturnValueOnce(
      new Promise((resolve) => {
        resolveA = resolve;
      }),
    )
    .mockReturnValueOnce(
      new Promise((resolve) => {
        resolveB = resolve;
      }),
    );
  const view = render(page(tool));
  fireEvent.click(screen.getByRole("button", { name: "复制（脱敏）" }));
  view.rerender(page({ ...tool, detail_revision: "2" }));
  resolveA("A");
  await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
  view.rerender(page({ ...tool, detail_revision: "3" }));
  resolveB("B");
  expect((await screen.findByRole("alert")).textContent).toContain("输出已更新");
  expect(load).toHaveBeenCalledTimes(2);
  expect(copy).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "展开完整输出" })).toBeTruthy();
  load.mockResolvedValueOnce("C");
  fireEvent.click(screen.getByRole("button", { name: "复制（脱敏）" }));
  await waitFor(() => expect(copy).toHaveBeenLastCalledWith("C"));
});

it("does not let a pending copy migrate to another runtime", async () => {
  const { load, copy, page } = harness();
  let resolveA!: (text: string) => void;
  load.mockReturnValueOnce(
    new Promise((resolve) => {
      resolveA = resolve;
    }),
  );
  const view = render(page(tool));
  fireEvent.click(screen.getByRole("button", { name: "复制（脱敏）" }));
  view.rerender(page(tool, "r2"));
  resolveA("runtime A");
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  expect(copy).not.toHaveBeenCalled();
  expect(load).toHaveBeenCalledTimes(1);
});

it("keeps readable output after a failed automatic final read and retries explicitly without a timer loop", async () => {
  vi.useFakeTimers();
  const { load, page } = harness();
  load
    .mockResolvedValueOnce("readable A")
    .mockRejectedValueOnce(new Error("read failed"))
    .mockResolvedValueOnce("latest B");
  const view = render(page(tool));
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "展开完整输出" }));
  });
  const ended = { ...tool, detail_revision: "2", status: "completed" };
  act(() => {
    view.rerender(page(ended, "r1", "s1", undefined, "claude-code", false));
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(300);
  });
  expect(sentenceText(screen.getByRole("alert"))).toBe("这次操作未能完成。请重试。");
  expect(screen.getByText("readable A")).toBeTruthy();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(10000);
  });
  expect(load).toHaveBeenCalledTimes(2);
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "读取最新输出" }));
  });
  expect(screen.getByText("latest B")).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();
  expect(load).toHaveBeenCalledTimes(3);
});

it("does no automatic running reads when a first expanded request is still pending across revisions", async () => {
  vi.useFakeTimers();
  const { load, page } = harness();
  let resolveA!: (text: string) => void;
  load.mockReturnValueOnce(
    new Promise((resolve) => {
      resolveA = resolve;
    }),
  );
  const view = render(page(tool));
  fireEvent.click(screen.getByRole("button", { name: "展开完整输出" }));
  for (let revision = 2; revision <= 10; revision++) {
    act(() => {
      view.rerender(page({ ...tool, detail_revision: String(revision) }));
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
  }
  expect(load).toHaveBeenCalledTimes(1);
  await act(async () => {
    resolveA("retired pending A");
  });
  expect(screen.queryByText("retired pending A")).toBeNull();
  load.mockResolvedValueOnce("latest output");
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "展开完整输出" }));
  });
  expect(screen.getByText("latest output")).toBeTruthy();
  expect(load).toHaveBeenCalledTimes(2);
});

it("ignores an earlier version's late load error after an explicit current read succeeds", async () => {
  const { load, page } = harness();
  let rejectA!: (error: Error) => void;
  load
    .mockReturnValueOnce(
      new Promise((_resolve, reject) => {
        rejectA = reject;
      }),
    )
    .mockResolvedValueOnce("current B");
  const view = render(page(tool));
  fireEvent.click(screen.getByRole("button", { name: "展开完整输出" }));
  view.rerender(page({ ...tool, detail_revision: "2" }));
  fireEvent.click(screen.getByRole("button", { name: "展开完整输出" }));
  await screen.findByText("current B");
  await act(async () => {
    rejectA(new Error("retired A failed"));
  });
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByText("current B")).toBeTruthy();
});

it("keeps a loaded raw body paired with its original terminal boundary until current revision is read", async () => {
  const { load, copy, page } = harness();
  const raw = 'A\nB\n\n\n{"exit_code":7,"signal":null}';
  const first: ChatEntry = { ...tool, text: raw, detail_bytes: raw.length, preview_truncated: false };
  const second: ChatEntry = {
    ...first,
    detail_revision: "2",
    text: "A\nB\n",
    terminal: { output_utf16: 4, exit_code: 7 },
  };
  load.mockResolvedValue(raw);
  const view = render(page(first));
  fireEvent.click(screen.getByRole("button", { name: "展开完整输出" }));
  await waitFor(() => expect(view.container.querySelector(".message-text > pre")?.textContent).toBe(raw));
  view.rerender(page(second));
  expect(view.container.querySelector(".message-text > pre")?.textContent).toBe(raw);
  expect(screen.getByText(/当前显示上次读取的输出/)).toBeTruthy();
  expect(load).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole("button", { name: "复制（脱敏）" }));
  await waitFor(() => expect(copy).toHaveBeenLastCalledWith("A\nB\n"));
  expect(view.container.querySelector(".message-text > pre")?.textContent).toBe("A\nB\n");
  fireEvent.click(screen.getByText("原始诊断"));
  fireEvent.click(screen.getByRole("button", { name: "复制原始诊断（脱敏）" }));
  await waitFor(() => expect(copy).toHaveBeenLastCalledWith(raw));
  expect(load).toHaveBeenCalledTimes(2);
  expect(load).toHaveBeenLastCalledWith(first.id, "2");
});
