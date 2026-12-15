import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ApiProvider, type ChatEntry, type ChatDelta, type ChatSnapshot } from "../src/api";
import { LocaleProvider } from "../src/lib/LocaleProvider";
import { Transcript } from "../src/features/projects/conversation/Transcript";
import { testData } from "./fixture";
import { detailReader } from "./support/chatDetail";
import { createFakeApi } from "./support/fakeApi";
import ownership from "../../../../crates/chat/src/tests/data/terminal-ownership-deltas.json";
import packets from "../../../../crates/chat/src/tests/data/terminal-projection-deltas.json";
import { applyChanges } from "../src/features/projects/conversation/updates";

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
it("projects actual SDK Changes into stdout-only full/copy and separate terminal outcomes", async () => {
  const { load, copy, page } = harness();
  const raw = [
    "A\nB\n",
    'A\nB\n\n\n{"exit_code":7,"signal":null}',
    'A\nB\n🌿\r\n{"exit_code":7,"signal":null}\n\n{"exit_code":7,"signal":null}',
    'A\nB\n🌿\r\n{"exit_code":7,"signal":null}\n\n{"exit_code":null,"signal":"TERM"}',
  ];
  const readable = [
    "A\nB\n",
    "A\nB\n",
    'A\nB\n🌿\r\n{"exit_code":7,"signal":null}',
    'A\nB\n🌿\r\n{"exit_code":7,"signal":null}',
  ];
  let snapshot: ChatSnapshot | undefined;
  const view = render(<></>);
  for (const [index, frame] of packets.entries()) {
    snapshot = applyChanges(snapshot, frame as ChatDelta);
    load.mockResolvedValue(raw[index]!);
    view.rerender(page(snapshot.entries[0]!));
    fireEvent.click(screen.getByRole("button", { name: index ? "读取最新输出" : "展开完整输出" }));
    await waitFor(() =>
      expect(view.container.querySelector(".message-text > pre")?.textContent).toBe(readable[index]),
    );
    fireEvent.click(screen.getByRole("button", { name: "复制（脱敏）" }));
    await waitFor(() => expect(copy).toHaveBeenLastCalledWith(readable[index]));
    expect(screen.queryByText(/^(退出码|信号) /)?.textContent ?? null).toBe(
      [null, "退出码 7", "退出码 7", "信号 TERM"][index],
    );
    expect(screen.queryByText("退出码 0")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "复制原始诊断（脱敏）", hidden: true }));
    await waitFor(() => expect(copy).toHaveBeenLastCalledWith(raw[index]));
  }
  expect(load).toHaveBeenCalledTimes(4);
});

it("keeps equivalent first terminal ownership current without re-reading or replacing loaded output", async () => {
  const { load, copy, page } = harness();
  load.mockResolvedValue("Foo");
  let snapshot = applyChanges(undefined, ownership[0] as ChatDelta);
  const view = render(page(snapshot.entries[0]!));
  fireEvent.click(screen.getByRole("button", { name: "展开完整输出" }));
  await waitFor(() => expect(view.container.querySelector(".message-text > pre")?.textContent).toBe("Foo"));
  const output = view.container.querySelector(".message-text > pre");
  const button = screen.getByRole("button", { name: "复制（脱敏）" });
  button.focus();
  snapshot = applyChanges(snapshot, ownership[1] as ChatDelta);
  view.rerender(page(snapshot.entries[0]!));
  expect(view.container.querySelector(".message-text > pre")).toBe(output);
  expect(screen.queryByText(/当前显示上次读取的输出/)).toBeNull();
  expect(screen.queryByRole("button", { name: "读取最新输出" })).toBeNull();
  expect(document.activeElement).toBe(button);
  fireEvent.click(button);
  await waitFor(() => expect(copy).toHaveBeenLastCalledWith("Foo"));
  expect(load).toHaveBeenCalledTimes(1);
});
