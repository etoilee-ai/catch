import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { ApiProvider, type Api, type ChatSnapshot } from "../src/api";
import { chatKeys } from "../src/queries/chat";
import {
  enqueueFollowup,
  sendSteer,
  useFollowupDispatch,
  useFollowups,
} from "../src/features/projects/conversation/followups";
import { testData } from "./fixture";
import { nextSnapshot } from "./support/engine-answers";
import { createFakeApi, type FakeData } from "./support/fakeApi";

afterEach(cleanup);

async function setup() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  let chat: ChatSnapshot = {
    runtime_id: "r1",
    agent: "codex",
    session_id: "c1",
    cwd: "/project",
    phase: "running",
    turn: 1,
    can_steer: true,
    streaming_entry_id: null,
    entries: [],
    requests: [],
    error: null,
    auth_required: false,
    stop_reason: null,
  };
  const data: FakeData = { ...testData, runtimes: [chat] };
  // The connection's next snapshot, as catch-chat announces it.
  const change = (fields: Partial<ChatSnapshot>) => {
    chat = { ...chat, ...fields };
    nextSnapshot(data, chat);
    api.announceChat();
  };
  const prompt = vi.fn<(id: string, text: string) => Promise<void>>(async () => {
    change({ phase: "running", stop_reason: null, turn: chat.turn + 1 });
  });
  const steer = vi.fn<Api["chatSteer"]>();
  const api = createFakeApi(data, { chatPrompt: prompt, chatSteer: steer });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <ApiProvider api={api}>
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    </ApiProvider>
  );
  const { result } = renderHook(
    () => {
      useFollowupDispatch();
      return useFollowups();
    },
    { wrapper },
  );
  await waitFor(() => expect(client.getQueryState(chatKeys.runtimes)?.status).toBe("success"));
  act(() => {
    enqueueFollowup(client, chat, "first");
    enqueueFollowup(client, chat, "second");
  });
  return { prompt, result, change, steer, send: (text: string) => sendSteer(client, api, chat, text) };
}

it("sends one queued message for each completed turn without an open pane", async () => {
  const { prompt, result, change } = await setup();
  expect(prompt).not.toHaveBeenCalled();
  act(() => change({ phase: "ready", stop_reason: "EndTurn" }));
  await waitFor(() => expect(prompt.mock.calls).toEqual([["r1", "first"]]));
  await waitFor(() => expect(result.current.map((item) => item.text)).toEqual(["second"]));
  act(() => change({ phase: "ready", stop_reason: "EndTurn" }));
  await waitFor(() =>
    expect(prompt.mock.calls).toEqual([
      ["r1", "first"],
      ["r1", "second"],
    ]),
  );
  await waitFor(() => expect(result.current).toHaveLength(0));
});

it("holds all pending messages when the preceding turn is cancelled", async () => {
  const { prompt, result, change } = await setup();
  act(() => change({ phase: "ready", stop_reason: "Cancelled" }));
  await waitFor(() => expect(result.current.every((item) => item.state === "held")).toBe(true));
  expect(result.current).toHaveLength(2);
  expect(prompt).not.toHaveBeenCalled();
});

it("reports uncertain delivery without resending or advancing the queue", async () => {
  const { prompt, result, change } = await setup();
  const unknown = new Error("Delivery unknown");
  prompt.mockRejectedValueOnce(unknown);
  act(() => change({ phase: "ready", stop_reason: "EndTurn" }));
  await waitFor(() => expect(result.current[0]?.error).toEqual({ kind: "unconfirmed", cause: unknown }));
  expect(result.current.map((item) => item.state)).toEqual(["held", "held"]);
  expect(prompt.mock.calls).toEqual([["r1", "first"]]);
});

it("retains definite rejection and unknown steering as distinct states without dispatching the queue", async () => {
  const { steer, send, prompt, result } = await setup();
  const rejected = {
    kind: "rejected",
    failure: { kind: "chat_issue", reason: { code: "followup_closed" } },
  } as const;
  const unconfirmed = { kind: "unconfirmed", message: "Delivery unknown" } as const;
  steer.mockResolvedValueOnce(rejected).mockResolvedValueOnce(unconfirmed);
  act(() => void send("first steer"));
  await waitFor(() =>
    expect(result.current.find((item) => item.text === "first steer")?.error).toEqual(rejected),
  );
  act(() => void send("second steer"));
  await waitFor(() =>
    expect(result.current.find((item) => item.text === "second steer")?.error).toEqual(unconfirmed),
  );
  expect(result.current.map((item) => item.state)).toEqual(["queued", "queued", "held", "held"]);
  expect(prompt).not.toHaveBeenCalled();
});
