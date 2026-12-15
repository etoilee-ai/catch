import { chatDetail } from "./support/chatDetail";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ApiProvider, type ChatDelta, type ChatSnapshot } from "../src/api";
import { createFakeApi } from "./support/fakeApi";
import { LocaleProvider } from "../src/lib/LocaleProvider";
import { Transcript } from "../src/features/projects/conversation/Transcript";
import { conversationDetailReader } from "../src/features/projects/conversation/conversationReadModel";
import { applyChanges } from "../src/features/projects/conversation/updates";
import { testData } from "./fixture";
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

const bytes = (text: string) => new TextEncoder().encode(text).byteLength;
const baselineEnd = "\r\n🌿BASE";
// ASCII filler, so its byte count is its length.
const fillerBytes = (large: boolean) => (large ? 60 : 10) * 1024 * 1024;
const baselineFor = (large: boolean) => "L".repeat(fillerBytes(large)) + baselineEnd;
// The bodies run to tens of megabytes: their sizes are counted as they grow, since encoding them
// again on every read made the measuring cost most of the test's time.
const baselineBytesFor = (large: boolean) => fillerBytes(large) + bytes(baselineEnd);
const chunk = "d".repeat(10 * 1024) + "🌿\r\n";
// Found among the status lines: a text query would normalise the whole multi-megabyte body on
// every check.
const outdatedNotice = () =>
  screen.queryAllByRole("status").find((status) => /当前显示上次读取的输出/.test(status.textContent ?? "")) ??
  null;
const footer = '\n\n{"exit_code":0,"signal":null}';

const scenarios = Object.entries(packets.scenarios).flatMap(([order, deltas]) =>
  (order.startsWith("phase-") ? [100, 400] : [100]).map((pace) => ({ order, deltas, pace })),
);
it.each(scenarios)(
  "bounds actual full-detail transport through $order at $pace ms",
  async ({ order, deltas, pace }) => {
    const baseline = baselineFor(order.includes("large"));
    const baselineBytes = baselineBytesFor(order.includes("large"));
    vi.useFakeTimers();
    let snapshot: ChatSnapshot | undefined;
    let expected = baseline;
    let expectedBytes = baselineBytes;
    let readable = baseline;
    let previousBytes = 0;
    let transferred = 0;
    let explicitRead = true;
    const automatic: { at: number; bytes: number }[] = [];
    const api = createFakeApi(testData);
    const detail = vi.spyOn(api, "chatDetail").mockImplementation(async (_runtime, _id, revision) => {
      if (revision !== snapshot!.entries[0]!.detail_revision) throw { kind: "chat_detail_changed" };
      transferred += expectedBytes;
      if (!explicitRead) automatic.push({ at: Date.now(), bytes: expectedBytes });
      return chatDetail(expected, snapshot!.entries[0]!);
    });
    const copied = vi.spyOn(api, "chatCopy");
    const client = new QueryClient();
    const files = { agent: "claude-code", sessionId: "session", runtimeId: "runtime-1" };
    const load = conversationDetailReader(api, files);
    const page = () => (
      <LocaleProvider systemLanguage="zh">
        <ApiProvider api={api}>
          <QueryClientProvider client={client}>
            <Transcript
              entries={snapshot!.entries}
              agent={files.agent}
              mode="all"
              ongoing={["running", "cancelling", "connecting"].includes(snapshot!.phase)}
              streamingEntryId={snapshot!.streaming_entry_id}
              loadDetail={load}
              files={files}
            />
          </QueryClientProvider>
        </ApiProvider>
      </LocaleProvider>
    );
    const receive = (delta: unknown) => {
      snapshot = applyChanges(snapshot, delta as ChatDelta);
      const size = snapshot.entries[0]!.detail_bytes;
      if (previousBytes && size > previousBytes) {
        const isFooter = size - previousBytes === bytes(footer);
        expected += isFooter ? footer : chunk;
        expectedBytes += bytes(isFooter ? footer : chunk);
        readable += isFooter ? "" : chunk;
      }
      previousBytes = size;
    };
    receive(deltas[0]);
    const view = render(page());
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "展开完整输出" }));
    });
    explicitRead = false;
    const output = view.container.querySelector(".message-text > pre");
    const details = view.container.querySelector("details.message-tool");
    const invocation = view.container.querySelector("details.tool-invocation");
    const copy = screen.getByRole("button", { name: "复制（脱敏）" });
    copy.focus();
    expect(output?.textContent?.length).toBe(baseline.length);
    let checkpointBytes = baselineBytes;
    let displayedRevision = snapshot!.entries[0]!.detail_revision;
    const checkCopy = () =>
      expect(copied.mock.lastCall?.[0] === readable, "copy must contain independent complete body").toBe(
        true,
      );
    const checkDetailCount = (count: number) => expect(detail.mock.calls.length).toBe(count);
    for (let index = 1; index < deltas.length; index++) {
      receive(deltas[index]);
      act(() => {
        view.rerender(page());
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(pace);
      });
      // Flush each frame separately: batching all 100 updates would hide the IPC flood.
      const running = ["running", "cancelling"].includes(snapshot!.phase);
      expect(
        !running || detail.mock.calls.length === (index < 51 ? 1 : 2),
        "running updates must not transfer full bodies",
      ).toBe(true);
      expect(view.container.querySelector(".message-text > pre")).toBe(output);
      const awaitingVersion = running && snapshot!.entries[0]!.detail_revision !== displayedRevision;
      expect(!awaitingVersion || outdatedNotice() !== null).toBe(true);
      if (index === 50) {
        explicitRead = true;
        await act(async () => {
          fireEvent.click(copy);
        });
        checkCopy();
        checkpointBytes = expectedBytes;
        displayedRevision = snapshot!.entries[0]!.detail_revision;
        const count = detail.mock.calls.length;
        await act(async () => {
          fireEvent.click(copy);
        });
        checkDetailCount(count);
        explicitRead = false;
      }
      expect(view.container.querySelector("details.message-tool")).toBe(details);
      expect(view.container.querySelector("details.tool-invocation")).toBe(invocation);
      expect(document.activeElement).toBe(copy);
    }
    const settlement = (expectedBytes / (8 * 1024 * 1024)) * 1000 + 500;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(settlement);
    });
    expect(view.container.querySelector(".message-text > pre")?.textContent === readable).toBe(true);
    expect(outdatedNotice()).toBeNull();
    await act(async () => {
      fireEvent.click(copy);
    });
    expect(copied.mock.lastCall?.[0] === readable).toBe(true);
    console.warn(JSON.stringify({ order, pace, calls: detail.mock.calls.length, transferred }));
    expect(
      automatic.every(
        (read, index) =>
          index === 0 || read.at - automatic[index - 1]!.at >= (read.bytes / (8 * 1024 * 1024)) * 1000,
      ),
    ).toBe(true);
    const seconds = (deltas.length * pace + settlement) / 1000;
    const maxCalls = order.startsWith("phase-")
      ? Math.ceil((seconds * 8 * 1024 * 1024) / baselineBytes) + 3
      : 3;
    expect(detail.mock.calls.length).toBeLessThanOrEqual(maxCalls);
    expect(transferred).toBeLessThanOrEqual(
      baselineBytes +
        checkpointBytes +
        expectedBytes +
        (order.startsWith("phase-") ? seconds * 8 * 1024 * 1024 : 0),
    );
  },
);
