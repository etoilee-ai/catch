import { chatDetail } from "./support/chatDetail";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";

import { ApiProvider, type Api, type ChatEntry, type ChatSnapshot } from "../src/api";
import { createFakeApi } from "./support/fakeApi";
import { ConversationPane } from "../src/features/projects/conversation/ConversationPane";
import { Transcript } from "../src/features/projects/conversation/Transcript";
import { LocaleProvider } from "../src/lib/LocaleProvider";
import { useChatUpdates } from "../src/features/projects/conversation/updates";
import { testData } from "./fixture";

vi.mock("../src/features/projects/conversation/useTranscriptVirtualizer", () => ({
  useTranscriptVirtualizer: (_scroll: unknown, entries: { id: string }[]) => ({
    rows: entries.map((entry, index) => ({ key: entry.id, index, start: 0 })),
    entries,
    total: 100,
    showJump: false,
    measure: () => {},
    cancelNavigation: () => {},
    pauseFollowing: () => {},
    scrollToEnd: () => {},
  }),
}));
const show = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, "showModal");
beforeAll(() =>
  Object.defineProperty(HTMLDialogElement.prototype, "showModal", {
    configurable: true,
    value: function (this: HTMLDialogElement) {
      this.open = true;
    },
  }),
);
afterAll(() =>
  show
    ? Object.defineProperty(HTMLDialogElement.prototype, "showModal", show)
    : Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal"),
);
afterEach(cleanup);

const entry: ChatEntry = {
  id: "recorded-answer",
  kind: "assistant",
  text: "`src/recorded.ts:3`",
  title: "",
  status: "completed",
  detail_bytes: 0,
  unavailable_bytes: 0,
  paths: [],
  at: null,
};
const scope = { agent: "codex", session_id: "references", runtime_id: "live", branch_id: null, cwd: "/live" };

it.each(["final", "interim"] as const)(
  "keeps an explicitly bounded %s reply actionable while the runtime runs",
  async (stage) => {
    const api = createFakeApi(testData);
    const read = vi.spyOn(api, "chatReferencePreview").mockImplementation(() => new Promise(() => {}));
    render(
      <LocaleProvider systemLanguage="zh">
        <ApiProvider api={api}>
          <QueryClientProvider client={new QueryClient()}>
            <Transcript
              entries={[{ ...entry, reply_stage: stage }]}
              agent="codex"
              mode="all"
              ongoing
              loadDetail={async () => chatDetail("")}
              referenceScope={scope}
              files={{ agent: "codex", sessionId: "references", runtimeId: "live" }}
            />
          </QueryClientProvider>
        </ApiProvider>
      </LocaleProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "预览文件：src/recorded.ts:3" }));
    await waitFor(() =>
      expect(read).toHaveBeenCalledWith(scope, entry.id, "src/recorded.ts:3", "inline_code"),
    );
  },
);

it("keeps a recorded unknown-stage reply static in prompt history while another turn streams", async () => {
  const prompt: ChatEntry = { ...entry, id: "prompt-record/0", kind: "user", text: "历史问题" };
  const api = createFakeApi({
    ...testData,
    histories: [
      {
        agent: "codex",
        session_id: "references",
        cwd: "/history",
        source_available: true,
        entries: [prompt, entry],
        notice: null,
      },
    ],
    runtimes: [
      {
        runtime_id: "live",
        agent: "codex",
        session_id: "references",
        cwd: "/live",
        phase: "running",
        streaming_entry_id: "new-chunk",
        turn: 2,
        can_steer: false,
        entries: [
          prompt,
          entry,
          { ...prompt, id: "new-prompt", text: "新问题" },
          { ...entry, id: "new-chunk", text: "`src/unfinished.ts:3" },
        ],
        requests: [],
        error: null,
        auth_required: false,
        stop_reason: null,
      },
    ],
  });
  const read = vi.spyOn(api, "chatReferencePreview").mockImplementation(() => new Promise(() => {}));
  render(
    <LocaleProvider systemLanguage="zh">
      <ApiProvider api={api}>
        <QueryClientProvider client={new QueryClient()}>
          <ConversationPane
            agent="codex"
            sessionId="references"
            source={{ kind: "prompt", recordId: "prompt-record", text: prompt.text }}
            span=""
            artifacts={[]}
            onPreview={() => {}}
            onConnected={() => {}}
            onFocusRuntimeChange={() => {}}
            onSessionKnown={() => {}}
            onClose={() => {}}
          />
        </QueryClientProvider>
      </ApiProvider>
    </LocaleProvider>,
  );
  const reference = await screen.findByRole("button", { name: "预览文件：src/recorded.ts:3" });
  expect(screen.queryByText("新问题")).toBeNull();
  fireEvent.click(reference);
  await waitFor(() =>
    expect(read.mock.calls[0]?.[0]).toEqual({ ...scope, cwd: "/history", runtime_id: null }),
  );
});

function runningSnapshot(entries: ChatEntry[], streaming: string | null): ChatSnapshot {
  return {
    runtime_id: "live",
    agent: "codex",
    session_id: "references",
    cwd: "/live",
    phase: "running",
    turn: 2,
    can_steer: false,
    streaming_entry_id: streaming,
    entries,
    requests: [],
    error: null,
    auth_required: false,
    stop_reason: null,
  };
}

function LivePane() {
  useChatUpdates();
  return (
    <ConversationPane
      agent="codex"
      sessionId="references"
      span=""
      artifacts={[]}
      onPreview={() => {}}
      onConnected={() => {}}
      onFocusRuntimeChange={() => {}}
      onSessionKnown={() => {}}
      onClose={() => {}}
    />
  );
}

function renderLive(api: Api) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(
    <LocaleProvider systemLanguage="zh">
      <ApiProvider api={api}>
        <QueryClientProvider client={client}>
          <LivePane />
        </QueryClientProvider>
      </ApiProvider>
    </LocaleProvider>,
  );
  return () => {
    view.unmount();
    client.clear();
  };
}

it("keeps an unknown-stage baseline actionable on first attachment to an already running turn", async () => {
  const api = createFakeApi({ ...testData, runtimes: [runningSnapshot([entry], null)] });
  const read = vi.spyOn(api, "chatReferencePreview").mockImplementation(() => new Promise(() => {}));
  const dispose = renderLive(api);
  try {
    fireEvent.click(await screen.findByRole("button", { name: "预览文件：src/recorded.ts:3" }));
    await waitFor(() =>
      expect(read).toHaveBeenCalledWith(scope, entry.id, "src/recorded.ts:3", "inline_code"),
    );
  } finally {
    dispose();
  }
});

it("uses selected snapshot facts and enables references after a same-cursor metadata-only clear", async () => {
  const final = { ...entry, id: "previous-final", reply_stage: "final" as const, text: "`src/final.ts:4`" };
  const live = { ...entry, id: "opaque-live", text: "`src/live.ts:5`" };
  const snapshot = runningSnapshot([entry, final, live], live.id);
  const api = createFakeApi({ ...testData, runtimes: [snapshot] });
  let announce: (() => void) | undefined;
  vi.spyOn(api, "onChatChanged").mockImplementation(async (listener) => {
    announce = listener;
    return () => {};
  });
  const changes = vi
    .spyOn(api, "chatChanges")
    .mockResolvedValueOnce({ cursor: 7, reset: true, snapshot, changes: [] })
    .mockResolvedValueOnce({
      cursor: 7,
      reset: false,
      snapshot: { ...snapshot, entries: [], streaming_entry_id: null },
      changes: [],
    });
  const copy = vi.spyOn(api, "chatCopy");
  const read = vi.spyOn(api, "chatReferencePreview").mockImplementation(() => new Promise(() => {}));
  const dispose = renderLive(api);
  try {
    await screen.findByRole("button", { name: "预览文件：src/final.ts:4" });
    expect(screen.getByRole("button", { name: "预览文件：src/recorded.ts:3" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "预览文件：src/live.ts:5" })).toBeNull();
    const article = screen.getByText("src/live.ts:5").closest("article")!;
    fireEvent.click(within(article).getByRole("button", { name: "复制（脱敏）" }));
    await waitFor(() => expect(copy).toHaveBeenCalledWith(live.text));
    await waitFor(() => expect(announce).toBeTypeOf("function"));
    act(() => announce!());
    fireEvent.click(await screen.findByRole("button", { name: "预览文件：src/live.ts:5" }));
    await waitFor(() => expect(read).toHaveBeenCalledWith(scope, live.id, "src/live.ts:5", "inline_code"));
    expect(changes.mock.calls).toEqual([
      ["live", null],
      ["live", 7],
    ]);
  } finally {
    dispose();
  }
});

it("never activates a repaired partial reference and converges to the completed authored reference", async () => {
  const live = { ...entry, id: "opaque-fragment", text: "`src/partial.ts:6" };
  const snapshot = runningSnapshot([live], live.id);
  const api = createFakeApi({ ...testData, runtimes: [snapshot] });
  let announce: (() => void) | undefined;
  vi.spyOn(api, "onChatChanged").mockImplementation(async (listener) => {
    announce = listener;
    return () => {};
  });
  vi.spyOn(api, "chatChanges")
    .mockResolvedValueOnce({ cursor: 4, reset: true, snapshot, changes: [] })
    .mockResolvedValueOnce({
      cursor: 5,
      reset: false,
      snapshot: { ...snapshot, phase: "ready", entries: [], streaming_entry_id: null },
      changes: [{ kind: "append", index: 0, text: "`" }],
    });
  const dispose = renderLive(api);
  try {
    await screen.findByText("src/partial.ts:6");
    expect(screen.queryByRole("button", { name: "预览文件：src/partial.ts:6" })).toBeNull();
    await waitFor(() => expect(announce).toBeTypeOf("function"));
    act(() => announce!());
    expect(await screen.findByRole("button", { name: "预览文件：src/partial.ts:6" })).toBeTruthy();
  } finally {
    dispose();
  }
});

it.each(["final", "interim"] as const)("trusts the active entry fact even while its stage is %s", (stage) => {
  const api = createFakeApi(testData);
  const client = new QueryClient();
  const content = (streamingEntryId: string | null) => (
    <LocaleProvider systemLanguage="zh">
      <ApiProvider api={api}>
        <QueryClientProvider client={client}>
          <Transcript
            entries={[{ ...entry, reply_stage: stage }]}
            agent="codex"
            mode="all"
            ongoing
            streamingEntryId={streamingEntryId}
            loadDetail={async () => chatDetail("")}
            referenceScope={scope}
            files={{ agent: "codex", sessionId: "references", runtimeId: "live" }}
          />
        </QueryClientProvider>
      </ApiProvider>
    </LocaleProvider>
  );
  const view = render(content(entry.id));
  try {
    expect(screen.queryByRole("button", { name: "预览文件：src/recorded.ts:3" })).toBeNull();
    view.rerender(content(null));
    expect(screen.getByRole("button", { name: "预览文件：src/recorded.ts:3" })).toBeTruthy();
  } finally {
    view.unmount();
    client.clear();
  }
});
