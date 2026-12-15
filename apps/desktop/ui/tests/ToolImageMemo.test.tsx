import { detailReader } from "./support/chatDetail";
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, it, vi } from "vitest";
import type { ChatEntry } from "../src/api";
import { createFakeApi } from "./support/fakeApi";
import { EntryBody } from "../src/features/projects/conversation/EntryBody";
import { Transcript } from "../src/features/projects/conversation/Transcript";
import { testData } from "./fixture";
import { renderWithProviders } from "./support/renderWithProviders";

vi.mock("../src/features/projects/conversation/EntryBody", () => ({
  EntryBody: vi.fn<typeof EntryBody>(({ entry }) => <span>{`body:${entry.id}`}</span>),
}));
vi.mock(
  "../src/features/projects/conversation/useTranscriptVirtualizer",
  () => import("./support/virtualizer"),
);
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

it("skips unchanged tool bodies when the transcript rerenders with an image-bearing run", async () => {
  const entry = (id: string, kind: ChatEntry["kind"], fields: Partial<ChatEntry> = {}): ChatEntry => ({
    id,
    kind,
    title: "",
    text: "",
    status: "completed",
    detail_bytes: 0,
    unavailable_bytes: 0,
    paths: [],
    at: null,
    ...fields,
  });
  const image = entry("image", "image", { image: { sender: "assistant", tool_id: "a" } });
  const entries = [entry("prompt", "user"), entry("a", "tool"), entry("b", "tool"), image];
  const files = { agent: "codex", sessionId: "images", runtimeId: null };
  const load = vi.fn<(id: string) => Promise<string>>().mockResolvedValue("");
  const read = detailReader(load);
  function View() {
    const [streamingEntryId, setStreamingEntryId] = useState<string | null>(null);
    return (
      <>
        <button onClick={() => setStreamingEntryId("unrelated-streaming-entry")}>Update stream</button>
        <Transcript
          entries={entries}
          agent="codex"
          mode="compact"
          ongoing={false}
          streamingEntryId={streamingEntryId}
          loadDetail={read}
          files={files}
        />
      </>
    );
  }
  renderWithProviders(<View />, { api: createFakeApi(testData) });
  fireEvent.click(screen.getByText("工作过程", { exact: true }));
  await screen.findByText("body:a");
  const calls = vi.mocked(EntryBody).mock.calls;
  expect(calls.find(([props]) => props.entry.id === "a")?.[0].images).toEqual([image]);
  const noImages = calls.find(([props]) => props.entry.id === "b")?.[0].images;
  vi.mocked(EntryBody).mockClear();
  fireEvent.click(screen.getByRole("button", { name: "Update stream" }));
  expect(EntryBody).not.toHaveBeenCalled();
  expect(noImages).toBeUndefined();
});
