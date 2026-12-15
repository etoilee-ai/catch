import assert from "node:assert/strict";
import { test } from "node:test";
import { mentionsSession } from "./session-identity.ts";
import { score, type Task } from "./agent-score.ts";

test("missed evidence distinguishes identical session IDs across agents", () => {
  const task: Task = {
    id: "id",
    question: "?",
    answer: "a",
    language: "en",
    kind: "exact",
    evidence: [[{ agent: "agent-a", session: "s1", quote: "q" }]],
  };
  const sessions = new Set(["agent-a/s1", "agent-b/s1"]);
  const check = (command: string, agent: string, content = JSON.stringify({ agent, session_id: "s1" })) =>
    score(
      [
        {
          type: "assistant",
          message: { content: [{ type: "tool_use", id: "t", name: "Bash", input: { command } }] },
        },
        {
          type: "user",
          message: {
            content: [{ type: "tool_result", tool_use_id: "t", content }],
          },
        },
      ],
      { task, group: "B", repeat: 1, sessions, boundaries: [], written: [], stopped: null },
    ).missed;
  assert.deepEqual(check("catch messages agent-b s1", "agent-b"), ["not_seen"]);
  assert.deepEqual(check("catch messages agent-a s1", "agent-b"), ["opened"]);
  assert.deepEqual(check("catch search q", "agent-a"), ["seen"]);
  const heading = "agent-a  Project  s1  messages 1-5 of 5";
  assert.deepEqual(check("catch messages $agent $id", "", heading), ["seen"]);
  assert.deepEqual(check("sqlite3 library.db", "", heading), ["not_seen"]);
  assert.deepEqual(check("cd /tmp && catch search needle", "", "(no time)  agent-a  Project  s1"), ["seen"]);
  assert.deepEqual(check("sqlite3 db; catch search needle", "", "(no time)  agent-a  Project  s1"), [
    "not_seen",
  ]);
});

test("Markdown entries and repeated commands pair each agent with its own session", () => {
  const evidence = { agent: "agent-a", session: "s1" };
  const sessions = new Set(["agent-a/s1", "agent-b/s1"]);
  for (const text of [
    "- [agent-a · s1](conversation-00001.md)",
    "# agent-a · s1",
    "catch messages agent-a s2; catch messages agent-a s1",
  ])
    assert(mentionsSession(text, evidence, sessions), text);
  assert(!mentionsSession("- [agent-a · s2](a.md)\n- [agent-b · s1](b.md)", evidence, sessions));
});
test("a unique session must still be a whole ID", () => {
  const sessions = new Set(["a/s1"]);
  for (const id of ["s10", "xs1", "s1-2", "s1.more"])
    assert(!mentionsSession(id, { agent: "a", session: "s1" }, sessions), id);
});

test("shared IDs cannot be paired across shell commands", () => {
  for (const op of ["&&", ";", "||", "|", "&"])
    assert(
      !mentionsSession(
        "echo agent-a " + op + " s1",
        { agent: "agent-a", session: "s1" },
        new Set(["agent-a/s1", "agent-b/s1"]),
      ),
      op,
    );
});

test("CLI results keep project punctuation separate from command operators", () => {
  const evidence = { agent: "agent-a", session: "s1" },
    sessions = new Set(["agent-a/s1", "agent-b/s1"]);
  for (const project of ["Client (Archive)", "(unclassified)", "A & B", "Two  spaces"]) {
    const row = "2026-12-14 12:00Z  agent-a  " + project + "  s1";
    assert(mentionsSession(row, evidence, sessions, "cli"));
    assert(!mentionsSession(row.replace("agent-a", "agent-b"), evidence, sessions, "cli"));
  }
});

test("catch messages headers keep the session before the status", () => {
  const sessions = new Set(["a/s1", "b/s1"]);
  const seen = (line: string) => mentionsSession(line, { agent: "a", session: "s1" }, sessions, "cli");
  for (const status of ["messages 1-5 of 5", "no prompts or replies"]) {
    assert(seen("a  Client  (Archive)  s1  " + status));
    assert(!seen("b  a  s1  " + status));
  }
  assert(seen("other  text and a/s1"));
  assert(!seen("2026-12-14 12:00Z  b  a  s1"));
});

test("labeled database results distinguish the agent from a project named after another agent", () => {
  const sessions = new Set(["codex/s1", "claude-code/s1"]);
  for (const sep of ["  ", "\t"]) {
    const line =
      ["agent", "project", "session_id"].join(sep) + "\n" + ["codex", "claude-code", "s1"].join(sep);
    assert(mentionsSession(line, { agent: "codex", session: "s1" }, sessions, "output"));
    assert(!mentionsSession(line, { agent: "claude-code", session: "s1" }, sessions, "output"));
  }
  assert(
    mentionsSession(
      "results  include  claude-code/s1",
      { agent: "claude-code", session: "s1" },
      sessions,
      "output",
    ),
  );
});

test("SQLite pipes delimit result columns but separate commands in input", () => {
  const row = "agent|project|session_id\ncodex|claude-code|s1",
    sessions = new Set(["codex/s1", "claude-code/s1"]);
  for (const agent of ["codex", "claude-code"]) {
    assert.equal(mentionsSession(row, { agent, session: "s1" }, sessions, "output"), agent === "codex");
    assert(!mentionsSession(row, { agent, session: "s1" }, sessions, "input"));
  }
});

test("unlabeled columns do not identify an agent with a shared session ID", () => {
  const sessions = new Set(["codex/s1", "claude-code/s1"]);
  for (const row of ["codex s1", "codex|s1", "codex|claude-code|s1", "codex  s1", "codex\ts1"])
    for (const agent of ["codex", "claude-code"])
      assert(!mentionsSession(row, { agent, session: "s1" }, sessions, "output"), row);
});

test("a timestamp or message count cannot establish the source of SQL output", () => {
  const sessions = new Set(["codex/s1", "claude-code/s1"]);
  for (const row of [
    "codex  s1  messages 1-2 of 3",
    "(no time)  codex  s1",
    "codex  P  s1  no prompts or replies",
  ])
    assert(!mentionsSession(row, { agent: "codex", session: "s1" }, sessions, "output"), row);
});
