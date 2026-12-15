import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { review } from "./codex-review.ts";
import { SHELL_REVIEW } from "./agent-score.ts";

test("Codex search status 1 means no hits and status 2 means failure regardless of output", () => {
  const dir = mkdtempSync(join(tmpdir(), "catch-review-"));
  try {
    const file = join(dir, "trace.jsonl");
    const task = {
      id: "t",
      language: "en",
      question: "What?",
      answer: "",
      facts: [],
      evidence: [],
      kind: "no_answer",
    };
    for (const [code, output] of [
      [1, '{"hits":[]}'],
      [2, "Exit code 1\nUnexpected failure"],
    ] as const) {
      const events = [
        {
          type: "item.started",
          item: { id: "one", type: "command_execution", command: "catch --json search x" },
        },
        {
          type: "item.completed",
          item: {
            id: "one",
            type: "command_execution",
            command: "catch --json search x",
            exit_code: code,
            aggregated_output: output,
          },
        },
        { type: "item.completed", item: { type: "agent_message", text: "No answer" } },
        { type: "turn.completed", usage: { input_tokens: 1, output_tokens: 1 } },
      ];
      writeFileSync(file, events.map((e) => JSON.stringify(e)).join("\n"));
      const { run } = review(file, task, "B", 100, new Map());
      assert.equal(run.catch_calls, 1);
      assert.equal(run.catch_errors, code === 1 ? 0 : 1);
      assert.equal(run.read_chars, output.length);
      assert.equal(run.turns, 1);
      assert.equal(run.denials, null);
      assert(!run.review.includes(SHELL_REVIEW));
      const start = {
        type: "item.started",
        item: { id: "two", type: "command_execution", command: "catch -h" },
      };
      writeFileSync(file, [start, ...events].map((e) => JSON.stringify(e)).join("\n"));
      const pending = review(file, task, "B", 100, new Map()).run;
      assert(pending.review.includes(SHELL_REVIEW));
      assert.equal(pending.catch_calls, 2);
      assert.equal(pending.catch_errors, run.catch_errors);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a witness preserves operators and line boundaries in tool output", () => {
  const dir = mkdtempSync(join(tmpdir(), "catch-witness-"));
  try {
    const file = join(dir, "trace.jsonl");
    const doc = join(dir, "conversation-00001.md");
    const line = "if (state == READY)";
    writeFileSync(doc, "# codex · s\n\nProject: test\n\n## #1 · reply\n\n" + line + "\n");
    const task = {
      id: "t",
      language: "en",
      question: "What?",
      answer: "",
      facts: ["test"],
      kind: "decision",
      evidence: [[{ agent: "codex", session: "s", message: 1, in: "reply" as const, quote: line }]],
    };
    for (const output of [
      "conversation-00001.md:7:" + line,
      JSON.stringify({ messages: [{ text: "intro\n" + line }] }),
    ]) {
      const events = [
        ...["if (state != READY)", "if (state ==\nREADY)", "suffix " + line, output].map((value, id) => ({
          type: "item.completed",
          item: {
            type: "command_execution",
            id: String(id),
            command: "cat file",
            exit_code: 0,
            aggregated_output: value,
          },
        })),
        { type: "item.completed", item: { type: "agent_message", text: "Answer" } },
        { type: "turn.completed", usage: { input_tokens: 1, output_tokens: 1 } },
      ];
      writeFileSync(file, events.map((e) => JSON.stringify(e)).join("\n"));
      assert.deepEqual(review(file, task, "B", 100, new Map([["codex/s", doc]])).witnesses, ["3"]);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
