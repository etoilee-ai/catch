import { expect, it } from "vitest";
import type { ChatSnapshot, ChatEntry } from "../src/api";
import { applyChanges } from "../src/features/projects/conversation/updates";

const entry = (id: string, text: string): ChatEntry => ({
  id,
  text,
  kind: "assistant",
  title: "",
  status: "",
  detail_bytes: 0,
  unavailable_bytes: 0,
  paths: [],
  at: null,
});
const snapshot: ChatSnapshot = {
  runtime_id: "r",
  agent: "codex",
  session_id: "s",
  cwd: "/work",
  phase: "running",
  turn: 1,
  can_steer: false,
  streaming_entry_id: null,
  entries: [entry("old", "unchanged"), entry("current", "你好")],
  requests: [],
  error: null,
  auth_required: false,
  stop_reason: null,
};

it("applies appended text without mutating cached history and replaces tool updates", () => {
  const tool = { ...entry("tool", "latest output"), kind: "tool" as const, status: "completed" };
  const next = applyChanges(snapshot, {
    cursor: 3,
    reset: false,
    snapshot: { ...snapshot, entries: [], phase: "ready" },
    changes: [
      { kind: "append", index: 1, text: "世界" },
      { kind: "append", index: 1, text: "", reply_stage: "final" },
      { kind: "replace", index: 2, entry: tool },
    ],
  });
  expect(next.entries[0]).toBe(snapshot.entries[0]);
  expect(next.entries[1]?.text).toBe("你好世界");
  expect(next.entries[1]?.reply_stage).toBe("final");
  expect(snapshot.entries[1]?.text).toBe("你好");
  expect(snapshot.entries[1]?.reply_stage).toBeUndefined();
  expect(snapshot.entries).toHaveLength(2);
  expect(next.entries[2]).toBe(tool);
  expect(next.phase).toBe("ready");
});

it("replaces stale cached history when the engine resets an expired cursor", () => {
  const reset = { ...snapshot, entries: [entry("fresh", "fresh replay")] };
  expect(applyChanges(snapshot, { cursor: 900, reset: true, snapshot: reset, changes: [] })).toBe(reset);
});

it("clears the selected streaming identity on an empty metadata-only delta", () => {
  const previous = { ...snapshot, streaming_entry_id: "current" };
  const next = applyChanges(previous, {
    cursor: 7,
    reset: false,
    snapshot: { ...snapshot, entries: [], phase: "ready", streaming_entry_id: null },
    changes: [],
  });
  expect(next.streaming_entry_id).toBeNull();
  expect(previous.streaming_entry_id).toBe("current");
  expect(next.entries[0]).toBe(previous.entries[0]);
  expect(next.entries[1]).toBe(previous.entries[1]);
});

it("takes streaming identity from reset and incremental metadata rather than row position", () => {
  const reset = { ...snapshot, streaming_entry_id: "current" };
  expect(applyChanges(undefined, { cursor: 1, reset: true, snapshot: reset, changes: [] })).toBe(reset);
  const next = applyChanges(reset, {
    cursor: 2,
    reset: false,
    snapshot: { ...snapshot, entries: [], streaming_entry_id: "next" },
    changes: [{ kind: "append", index: 1, text: "世界" }],
  });
  expect(next.streaming_entry_id).toBe("next");
  expect(next.entries[1]?.text).toBe("你好世界");
});
