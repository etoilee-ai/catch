import { expect, it } from "vitest";
import type { ChatEntry } from "../src/api";
import { projectTranscript } from "../src/features/projects/conversation/transcriptRows";
import { transcriptDates } from "../src/features/projects/conversation/transcriptDates";

const at = (day: number, hour: number, minute: number) => new Date(2026, 11, day, hour, minute).getTime();
const entry = (id: string, timestamp: number | null, kind: ChatEntry["kind"] = "user"): ChatEntry => ({
  id,
  at: timestamp,
  kind,
  title: "",
  text: id,
  status: "completed",
  paths: [],
  detail_bytes: 0,
  unavailable_bytes: 0,
});

it("keeps unknown messages in place and starts a new day at local midnight", () => {
  const entries = [
    entry("unknown first", null),
    entry("evening", at(8, 23, 58)),
    entry("unknown middle", null),
    entry("midnight", at(9, 0, 3)),
    entry("later", at(9, 0, 4)),
  ];
  const rows = transcriptDates(projectTranscript(entries, [], "all", false));
  expect(rows.map((r) => r.id)).toEqual(entries.map((e) => e.id));
  expect(rows.map((r) => r.dayAt)).toEqual([undefined, at(8, 23, 58), undefined, at(9, 0, 3), undefined]);
});

it("groups the filtered messages and splits folded work at the day boundary", () => {
  const entries = [
    entry("user", at(8, 23, 58)),
    entry("work", at(8, 23, 59), "tool"),
    entry("work tomorrow", at(9, 0, 3), "tool"),
    entry("reply", at(9, 0, 4), "assistant"),
    entry("next user", at(9, 0, 5)),
  ];
  const compact = transcriptDates(projectTranscript(entries, [], "compact", false));
  expect(compact.filter((r) => r.dayAt !== undefined).map((r) => r.dayAt)).toEqual([
    at(8, 23, 58),
    at(9, 0, 3),
  ]);
  const mine = transcriptDates(projectTranscript(entries, [], "mine", false));
  expect(mine.map((r) => r.dayAt)).toEqual([at(8, 23, 58), at(9, 0, 5)]);
});
