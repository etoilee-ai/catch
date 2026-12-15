import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { expect, it, vi } from "vitest";
import { ApiProvider, type Api, type ChatSnapshot } from "../src/api";
import { useChatSnapshot, useChatUpdates } from "../src/features/projects/conversation/updates";
import { testData } from "./fixture";
import { createFakeApi } from "./support/fakeApi";

it("publishes metadata-only stream completion through ChatChanged with the same cursor", async () => {
  const snapshot: ChatSnapshot = {
    runtime_id: "runtime",
    agent: "test-agent",
    session_id: "session",
    cwd: "/project",
    phase: "running",
    turn: 1,
    can_steer: false,
    streaming_entry_id: "opaque-entry",
    entries: [
      {
        id: "opaque-entry",
        kind: "assistant",
        title: "",
        text: "Current text",
        status: "",
        detail_bytes: 0,
        unavailable_bytes: 0,
        paths: [],
        at: null,
      },
    ],
    requests: [],
    error: null,
    auth_required: false,
    stop_reason: null,
  };
  const chatChanges = vi
    .fn<Api["chatChanges"]>()
    .mockResolvedValueOnce({ cursor: 7, reset: true, snapshot, changes: [] })
    .mockResolvedValueOnce({
      cursor: 7,
      reset: false,
      snapshot: { ...snapshot, entries: [], phase: "ready", streaming_entry_id: null },
      changes: [],
    });
  let announce: (() => void) | undefined;
  const unsubscribe = vi.fn<() => void>();
  const api: Api = {
    ...createFakeApi(testData),
    chatChanges,
    onChatChanged: async (listener) => {
      announce = listener;
      return unsubscribe;
    },
  };
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <ApiProvider api={api}>
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    </ApiProvider>
  );
  const view = renderHook(
    () => {
      useChatUpdates();
      return useChatSnapshot(snapshot.runtime_id);
    },
    { wrapper },
  );
  try {
    await waitFor(() => expect(view.result.current.data?.snapshot.streaming_entry_id).toBe("opaque-entry"));
    const entry = view.result.current.data!.snapshot.entries[0];
    expect(announce).toBeTypeOf("function");
    act(() => announce!());
    await waitFor(() => expect(view.result.current.data?.snapshot.streaming_entry_id).toBeNull());
    expect(view.result.current.data?.cursor).toBe(7);
    expect(view.result.current.data?.snapshot.phase).toBe("ready");
    expect(view.result.current.data?.snapshot.entries[0]).toBe(entry);
    expect(chatChanges.mock.calls).toEqual([
      [snapshot.runtime_id, null],
      [snapshot.runtime_id, 7],
    ]);
  } finally {
    view.unmount();
    client.clear();
  }
  expect(unsubscribe).toHaveBeenCalledTimes(1);
});
