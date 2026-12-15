import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import type { ComponentProps } from "react";
import type { AssistantRuntime } from "@assistant-ui/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ChatEntry } from "../src/api";
import { liveTurn, testData } from "./fixture";
import { renderApp } from "./renderApp";
import { afterWrite, nextSnapshot } from "./support/engine-answers";
import { createFakeApi, type FakeData } from "./support/fakeApi";

const observed = vi.hoisted(() => ({
  largestSdkHistory: 0,
  runtime: undefined as AssistantRuntime | undefined,
}));
vi.mock("@assistant-ui/react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@assistant-ui/react")>();
  return {
    ...actual,
    AssistantRuntimeProvider: (props: ComponentProps<typeof actual.AssistantRuntimeProvider>) => {
      observed.runtime = props.runtime;
      observed.largestSdkHistory = Math.max(
        observed.largestSdkHistory,
        props.runtime.thread.getState().messages.length,
      );
      return <actual.AssistantRuntimeProvider {...props} />;
    },
  };
});
vi.mock(
  "../src/features/projects/conversation/useTranscriptVirtualizer",
  () => import("./support/virtualizer"),
);
afterEach(() => {
  cleanup();
  observed.largestSdkHistory = 0;
  observed.runtime = undefined;
});

it("keeps the full native transcript while the composer retains only send acknowledgement metadata", async () => {
  const first = testData.sessions[0]!;
  const entries: ChatEntry[] = Array.from({ length: 200 }, (_, index) => ({
    id: `record-${index}`,
    kind: "user",
    title: "",
    text: `Recorded message ${index}`,
    status: "",
    detail_bytes: 0,
    unavailable_bytes: 0,
    paths: [],
    at: null,
  }));
  const runtime = { ...liveTurn(first.session_id, 0).runtime, phase: "ready" as const, entries };
  const data: FakeData = { ...testData, runtimes: [runtime] };
  const current = () => data.runtimes!.find((each) => each.runtime_id === runtime.runtime_id)!;
  // As catch-chat answers: a prompt starts a turn with the user's message, a cancel ends it.
  const prompted = afterWrite(createFakeApi(data), "chatPrompt", (_id, text) => {
    const view = current();
    const sent = { ...entries[0]!, id: `prompt-${view.turn + 1}`, text };
    nextSnapshot(data, { ...view, phase: "running", turn: view.turn + 1, entries: [...view.entries, sent] });
  });
  const api = afterWrite(prompted, "chatCancel", () =>
    nextSnapshot(data, { ...current(), phase: "ready", stop_reason: "Cancelled" }),
  );
  const prompt = vi.spyOn(api, "chatPrompt");
  const cancel = vi.spyOn(api, "chatCancel");
  renderApp(data, "zh", api);
  fireEvent.click(await screen.findByRole("button", { name: /^登录页在 Safari/ }));
  expect(await screen.findByText("Recorded message 0")).toBeTruthy();
  expect(screen.getByText("Recorded message 199")).toBeTruthy();
  const composer = await screen.findByRole("textbox", { name: "给 Agent 的消息" });
  fireEvent.change(composer, { target: { value: "Continue from the native context" } });
  fireEvent.keyDown(composer, { key: "Enter", code: "Enter" });
  await waitFor(() =>
    expect(prompt).toHaveBeenCalledWith(runtime.runtime_id, "Continue from the native context"),
  );
  await waitFor(() => expect(observed.runtime!.thread.composer.getState().inTransit ?? []).toHaveLength(0));
  fireEvent.keyDown(composer, { key: "Escape", code: "Escape" });
  await waitFor(() => expect(cancel).toHaveBeenCalledWith(runtime.runtime_id));
  fireEvent.change(composer, { target: { value: "One more turn" } });
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "发送" }).hasAttribute("disabled")).toBe(false),
  );
  fireEvent.keyDown(composer, { key: "Enter", code: "Enter" });
  await waitFor(() => expect(prompt).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(observed.runtime!.thread.composer.getState().inTransit ?? []).toHaveLength(0));
  expect(observed.largestSdkHistory).toBeLessThanOrEqual(2);
  expect(observed.runtime!.thread.export().messages.length).toBeLessThanOrEqual(2);
});
