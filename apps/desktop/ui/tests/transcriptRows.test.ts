import { describe, expect, it } from "vitest";
import type { ChatEntry } from "../src/api";
import {
  projectTranscript,
  transcriptAnchor,
  type TranscriptRow,
} from "../src/features/projects/conversation/transcriptRows";
import { testData } from "./fixture";

const entry = (id: string, kind: ChatEntry["kind"], fields: Partial<ChatEntry> = {}): ChatEntry => ({
  id,
  kind,
  title: "",
  text: id,
  status: "",
  detail_bytes: 0,
  unavailable_bytes: 0,
  paths: [],
  at: null,
  ...fields,
});

const ids = (rows: TranscriptRow[]) => rows.map((row) => row.entries.map((each) => each.id));
const tool = (id: string, status = "completed") => entry(id, "tool", { status });

describe("conversation reading order", () => {
  it("anchors a surviving row or its user turn if the new mode hides it", () => {
    const entries = [
      entry("fragment", "assistant"),
      entry("user", "user"),
      tool("read"),
      tool("write"),
      entry("reply", "assistant", { reply_stage: "final" }),
      entry("next", "user"),
    ];
    const full = projectTranscript(entries, [], "all", false);
    const compact = projectTranscript(entries, [], "compact", false);
    const mine = projectTranscript(entries, [], "mine", false);
    expect(transcriptAnchor(full, compact, 3)).toBe(2);
    expect(transcriptAnchor(compact, full, 3)).toBe(4);
    expect(transcriptAnchor(full, mine, 4)).toBe(0);
    expect(transcriptAnchor(full, mine, 0)).toBe(0);
  });
  it("only folds interludes inside anchored turns with a final reply", () => {
    const entries = [
      entry("earlier assistant", "assistant"),
      tool("earlier tool"),
      entry("earlier thought", "thought"),
      entry("user", "user"),
      entry("interim reply", "assistant"),
      entry("thought", "thought"),
      tool("read"),
      tool("edit"),
      entry("steer-1-0", "user"),
      tool("test"),
      tool("failure", "failed"),
      tool("pending", "pending"),
      entry("answer", "assistant", { reply_stage: "final" }),
      entry("next user", "user"),
      entry("work in progress", "assistant"),
      tool("tail", "in_progress"),
    ];
    const compact = projectTranscript(entries, [], "compact", false);
    expect(ids(compact)).toEqual([
      ["earlier assistant"],
      ["earlier tool"],
      ["earlier thought"],
      ["user"],
      ["interim reply", "thought", "read", "edit"],
      ["steer-1-0"],
      ["test"],
      ["failure"],
      ["pending"],
      ["answer"],
      ["next user"],
      ["work in progress"],
      ["tail"],
    ]);
    expect(compact.filter((row) => row.toolRun).map((row) => row.id)).toEqual(["interim reply", "test"]);
    expect(ids(projectTranscript(entries, [], "all", false))).toEqual(entries.map((each) => [each.id]));
    expect(ids(projectTranscript(entries, [], "mine", false))).toEqual([
      ["user"],
      ["steer-1-0"],
      ["next user"],
    ]);
  });

  it("keeps live interludes and interrupted endings when a final reply is uncertain", () => {
    const entries = [
      entry("user", "user"),
      entry("first reply", "assistant"),
      tool("recorded tool"),
      entry("last chunk", "assistant", { reply_stage: "final" }),
    ];
    expect(ids(projectTranscript(entries, [], "compact", true))).toEqual(entries.map((each) => [each.id]));
    const interrupted = [...entries, entry("interrupted", "notice")];
    expect(ids(projectTranscript(interrupted, [], "compact", false))).toEqual(
      interrupted.map((each) => [each.id]),
    );
    for (const reply_stage of ["interim", undefined] as const) {
      const unconfirmed = [...entries.slice(0, -1), entry("last chunk", "assistant", { reply_stage })];
      expect(ids(projectTranscript(unconfirmed, [], "compact", false))).toEqual(
        entries.map((each) => [each.id]),
      );
    }
  });

  it("starts turns at automated tasks so their changes and interludes group as a user's would", () => {
    const entries = [
      entry("task", "task"),
      entry("interim", "assistant"),
      tool("edit", "completed"),
      entry("answer", "assistant", { reply_stage: "final" }),
      entry("woken", "task"),
      tool("verify"),
    ];
    const changed = { detail_bytes: 10, has_file_diff: true, detail_revision: "r1" };
    entries[2] = { ...entries[2]!, ...changed };
    const compact = projectTranscript(entries, [], "compact", false);
    expect(ids(compact)).toEqual([["task"], ["interim", "edit"], ["answer"], [], ["woken"], ["verify"]]);
    expect(compact[3]?.review).toEqual([{ id: "edit", detail_revision: "r1" }]);
    expect(ids(projectTranscript(entries, [], "mine", false))).toEqual([]);
  });

  it("groups completed tools across hidden interludes and stops at visible rows", () => {
    const artifact = testData.artifacts![0]!;
    const entries = [
      entry("user", "user"),
      tool("read"),
      entry("interim", "assistant"),
      entry("thought", "thought"),
      tool("test"),
      entry("artifact note", "assistant", { paths: [artifact.path] }),
      tool("write"),
      entry("answer", "assistant", { reply_stage: "final" }),
      entry("follow-up", "user"),
      tool("verify"),
    ];
    const compact = projectTranscript(entries, [artifact], "compact", false);

    expect(ids(compact)).toEqual([
      ["user"],
      ["read", "interim", "thought", "test", "artifact note", "write"],
      ["answer"],
      ["follow-up"],
      ["verify"],
    ]);
    // The card follows the turn's one work log instead of splitting it.
    expect(compact[1]?.artifacts).toEqual([artifact]);
  });

  it("folds file-write records into the work log until the turn's final reply", () => {
    const write = (id: string) => entry(id, "notice", { text: `/tmp/${id}`, paths: [`/tmp/${id}`] });
    const entries = [
      entry("user", "user"),
      tool("edit"),
      write("a.rs"),
      tool("test"),
      write("b.rs"),
      entry("answer", "assistant", { reply_stage: "final" }),
      write("report.md"),
      entry("steer-1-1", "user"),
      tool("fix"),
      write("c.rs"),
      entry("interrupted", "notice"),
    ];
    // A write right after the final reply stays beside it; work after a steer folds again.
    expect(ids(projectTranscript(entries, [], "compact", false))).toEqual([
      ["user"],
      ["edit", "a.rs", "test", "b.rs"],
      ["answer"],
      ["report.md"],
      ["steer-1-1"],
      ["fix", "c.rs"],
      ["interrupted"],
    ]);
    expect(ids(projectTranscript(entries, [], "all", false))).toEqual(entries.map((each) => [each.id]));
  });

  it("folds a failure the agent moved past and keeps one that ends the turn", () => {
    const entries = [
      entry("user", "user"),
      tool("read"),
      tool("first failure", "failed"),
      tool("retry"),
      tool("second failure", "failed"),
      tool("third failure", "failed"),
      tool("verify"),
      tool("last failure", "failed"),
      entry("reply", "assistant", { reply_stage: "final" }),
      entry("next", "user"),
      tool("follow-up"),
    ];
    // A final reply or a later turn does not recover a failure.
    expect(ids(projectTranscript(entries, [], "compact", false))).toEqual([
      ["user"],
      ["read", "first failure", "retry", "second failure", "third failure", "verify"],
      ["last failure"],
      ["reply"],
      ["next"],
      ["follow-up"],
    ]);
    // While the turn runs, its latest failure stays out until a later tool completes.
    const live = entries.slice(0, 8);
    expect(ids(projectTranscript(live, [], "compact", true)).at(-1)).toEqual(["last failure"]);
    expect(ids(projectTranscript([...live, tool("fixed")], [], "compact", true)).at(-1)).toEqual([
      "read",
      "first failure",
      "retry",
      "second failure",
      "third failure",
      "verify",
      "last failure",
      "fixed",
    ]);
    expect(ids(projectTranscript(entries, [], "all", false))).toEqual(entries.map((each) => [each.id]));
  });

  // A forked Codex subagent copies its parent's history without the prompts, so no turn has a start.
  it("lets a final reply close a turn when no prompt was recorded", () => {
    const entries = [
      entry("plan", "assistant", { reply_stage: "interim" }),
      tool("read"),
      tool("search"),
      entry("found", "assistant", { reply_stage: "interim" }),
      tool("edit"),
      entry("answer", "assistant", { reply_stage: "final" }),
      entry("aborted plan", "assistant", { reply_stage: "interim" }),
      tool("inspect"),
      tool("failure", "failed"),
      entry("report", "assistant", { reply_stage: "final" }),
      entry("unanswered", "assistant", { reply_stage: "interim" }),
      tool("tail"),
    ];
    for (const ongoing of [false, true])
      expect(ids(projectTranscript(entries, [], "compact", ongoing))).toEqual([
        ["plan", "read", "search", "found", "edit"],
        ["answer"],
        ["aborted plan", "inspect"],
        ["failure"],
        ["report"],
        ["unanswered"],
        ["tail"],
      ]);
    expect(ids(projectTranscript(entries, [], "all", false))).toEqual(entries.map((each) => [each.id]));
  });

  it("keeps images, written artifacts, and review anchored without crossing a follow-up", () => {
    const artifact = testData.artifacts![0]!;
    const entries = [
      entry("user", "user"),
      entry("attachment", "image", { image: { sender: "user", message_id: "user" } }),
      entry("write", "tool", {
        status: "completed",
        paths: [artifact.path],
        has_file_diff: true,
        detail_bytes: 10,
      }),
      entry("steer-1-1", "user"),
      tool("tail"),
      entry("reply", "assistant"),
      entry("next user", "user"),
    ];
    const compact = projectTranscript(entries, [artifact], "compact", false);
    expect(compact.map((row) => row.id)).toEqual([
      "user",
      "write",
      "steer-1-1",
      "tail",
      "reply",
      "review:user",
      "next user",
    ]);
    expect(compact[0]?.images?.map((image) => image.id)).toEqual(["attachment"]);
    expect(compact[1]?.artifacts).toEqual([artifact]);
    expect(compact[5]?.review?.map((review) => review.id)).toEqual(["write"]);
    expect(
      projectTranscript(entries, [artifact], "mine", false)[0]?.images?.map((image) => image.id),
    ).toEqual(["attachment"]);
  });
});
