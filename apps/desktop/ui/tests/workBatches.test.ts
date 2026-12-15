import { expect, it } from "vitest";
import type { ChatEntry } from "../src/api";
import { workBatchStarts } from "../src/features/projects/conversation/workBatches";

const entry = (id: string, kind: ChatEntry["kind"], toolKind?: "execute" | "read" | "other"): ChatEntry => ({
  id,
  kind,
  title: "exec command",
  text: id,
  status: "completed",
  paths: [],
  at: null,
  detail_bytes: 0,
  unavailable_bytes: 0,
  ...(toolKind ? { tool: { kind: toolKind } } : {}),
});

it("marks the three maximal adjacent tool batches while retaining original objects and order", () => {
  const tools = (start: number, count: number, kind: "execute" | "read" = "execute") =>
    Array.from({ length: count }, (_, index) => entry(`t${start + index}`, "tool", kind));
  const entries = [
    ...tools(0, 5),
    entry("progress-a", "assistant"),
    ...tools(5, 6),
    entry("progress-b", "assistant"),
    ...tools(11, 3),
    ...tools(14, 2, "read"),
  ];
  const batches = workBatchStarts(entries);
  expect([...batches.keys()]).toEqual(["t0", "t5", "t11"]);
  expect([...batches.values()].map((batch) => batch.map((item) => item.id))).toEqual([
    ["t0", "t1", "t2", "t3", "t4"],
    ["t5", "t6", "t7", "t8", "t9", "t10"],
    ["t11", "t12", "t13", "t14", "t15"],
  ]);
  const originalTools = entries.filter((item) => item.kind === "tool");
  [...batches.values()].flat().forEach((item, index) => expect(item).toBe(originalTools[index]));
  expect(entries.map((item) => item.id)).toEqual([
    "t0",
    "t1",
    "t2",
    "t3",
    "t4",
    "progress-a",
    "t5",
    "t6",
    "t7",
    "t8",
    "t9",
    "t10",
    "progress-b",
    "t11",
    "t12",
    "t13",
    "t14",
    "t15",
  ]);
});

it("uses every non-tool boundary and never guesses a typed kind from command-shaped names", () => {
  const entries = [
    entry("leading", "assistant"),
    entry("unknown", "tool", "other"),
    entry("thought", "thought"),
    entry("read", "tool", "read"),
    entry("progress", "assistant"),
    entry("adjacent", "assistant"),
    entry("tail", "tool"),
    entry("trailing", "assistant"),
  ];
  expect([...workBatchStarts(entries)].map(([id, batch]) => [id, batch.map((item) => item.id)])).toEqual([
    ["unknown", ["unknown"]],
    ["read", ["read"]],
    ["tail", ["tail"]],
  ]);
  expect(workBatchStarts([]).size).toBe(0);
  expect(workBatchStarts([entry("progress", "assistant")]).size).toBe(0);
});
