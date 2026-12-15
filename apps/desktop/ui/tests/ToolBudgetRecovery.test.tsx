import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ApiProvider, type ChatDelta, type ChatSnapshot } from "../src/api";
import { LocaleProvider } from "../src/lib/LocaleProvider";
import { Transcript } from "../src/features/projects/conversation/Transcript";
import { conversationDetailReader } from "../src/features/projects/conversation/conversationReadModel";
import { applyChanges } from "../src/features/projects/conversation/updates";
import { testData } from "./fixture";
import { chatDetail } from "./support/chatDetail";
import { createFakeApi } from "./support/fakeApi";
import packets from "../../../../crates/chat/src/tests/data/tool-budget-deltas.json";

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
afterEach(cleanup);

it.each(Object.entries(packets))(
  "keeps current %s full output and copy readable after the real SDK budget failure",
  async (kind, record) => {
    let snapshot: ChatSnapshot | undefined;
    for (const frame of record.frames) snapshot = applyChanges(snapshot, frame as ChatDelta);
    expect(snapshot!.phase).toBe("failed");
    const api = createFakeApi(testData);
    const read = vi.spyOn(api, "chatDetail").mockImplementation(async (_runtime, _id, revision) => {
      if (revision !== record.retained_revision) throw { kind: "chat_detail_changed" };
      return chatDetail(record.detail, snapshot!.entries[0]!);
    });
    const copy = vi.spyOn(api, "chatCopy");
    const files = {
      agent: snapshot!.agent,
      sessionId: snapshot!.session_id!,
      runtimeId: snapshot!.runtime_id,
    };
    const load = conversationDetailReader(api, files);
    const view = render(
      <LocaleProvider systemLanguage="zh">
        <ApiProvider api={api}>
          <QueryClientProvider client={new QueryClient()}>
            <Transcript
              entries={snapshot!.entries}
              agent={snapshot!.agent}
              mode="all"
              ongoing={false}
              loadDetail={load}
              files={files}
            />
          </QueryClientProvider>
        </ApiProvider>
      </LocaleProvider>,
    );
    const expected = kind === "terminal" ? "stdout" : "A";
    fireEvent.click(screen.getByRole("button", { name: "展开完整输出" }));
    await waitFor(() =>
      expect(view.container.querySelector(".message-text > pre")?.textContent).toBe(expected),
    );
    const button = screen.getByRole("button", { name: "复制（脱敏）" });
    button.focus();
    for (let retry = 0; retry < 3; retry++) {
      fireEvent.click(button);
      await waitFor(() => expect(copy).toHaveBeenCalledTimes(retry + 1));
      expect(copy).toHaveBeenLastCalledWith(expected);
    }
    expect(read).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenLastCalledWith(files.runtimeId, "tool-budget", record.retained_revision);
    expect(document.activeElement).toBe(button);
    expect(screen.queryByRole("alert")).toBeNull();
  },
);
