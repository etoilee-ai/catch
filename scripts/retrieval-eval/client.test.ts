import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import * as trial from "./trial.ts";
import * as reports from "./agent-report.ts";
import { score, SHELL_REVIEW, type Event } from "./agent-score.ts";

test("background launches and missing results do not certify foreground CLI statistics", () => {
  const command = "catch search q";
  const launch = (id: string, background: boolean): Event => ({
    type: "assistant",
    message: {
      content: [{ type: "tool_use", id, name: "Bash", input: { command, run_in_background: background } }],
    },
  });
  const result = (id: string, error: boolean, content = error ? "Exit code 2" : "started"): Event => ({
    type: "user",
    message: {
      content: [{ type: "tool_result", tool_use_id: id, is_error: error, content }],
    },
  });
  const check = (...extra: Event[]) =>
    score([launch("direct", false), result("direct", true), ...extra], {
      task: { id: "t", question: "q", answer: "", kind: "no_answer", language: "en", evidence: [] },
      group: "B",
      repeat: 1,
      sessions: new Set(),
      boundaries: [],
      written: [],
      stopped: null,
    });
  assert(!check().review.includes(SHELL_REVIEW));
  for (const error of [false, true]) {
    const run = check(launch("background", true), result("background", error));
    assert(run.review.includes(SHELL_REVIEW));
    assert.equal(run.catch_calls, 2);
    assert.equal(run.catch_errors, 1);
  }
  assert(check(launch("pending", false)).review.includes(SHELL_REVIEW));
  const denied = check(launch("denied", false), result("denied", true, "Permission denied"));
  assert(denied.review.includes(SHELL_REVIEW));
  assert.equal(denied.catch_errors, 1);
  assert.equal(denied.tool_errors, 1);
  for (const metadata of [
    { backgroundTaskId: "task" },
    { backgroundedByUser: true },
    { timedOutAfterMs: 1000 },
    { interrupted: true },
  ]) {
    const receipt = { ...result("auto", false), tool_use_result: metadata };
    const run = check(launch("auto", false), receipt);
    assert(run.review.includes(SHELL_REVIEW));
    assert.equal(run.catch_calls, 2);
    assert.equal(run.catch_errors, 1);
  }
  const done = { ...result("done", false), tool_use_result: { interrupted: false } };
  assert(!check(launch("done", false), done).review.includes(SHELL_REVIEW));
});

test("npm entry points use the runner's Node without adding host directories to PATH", () => {
  const tmp = mkdtempSync(join(tmpdir(), "launcher-"));
  try {
    const file = join(tmp, "example.mjs");
    writeFileSync(file, "#!/usr/bin/env node\nconsole.log(process.env.PATH,process.argv[2]);\n");
    const { program, prefix } = trial.clientCommand(file);
    assert.equal(
      execFileSync(program, [...prefix, "probe"], { env: { PATH: tmp }, encoding: "utf8" }).trim(),
      tmp + " probe",
    );
    assert.deepEqual(trial.clientCommand(process.execPath), { program: process.execPath, prefix: [] });
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
test("blind review keeps answer status and source identities without disclosing the interface", () => {
  const citation = { agent: "source", session_id: "id" };
  const final = {
    found: false,
    answer: "partial",
    conversations: [{ ...citation, path: "file.md", line: 3 }],
  };
  assert.deepEqual(reports.blindAnswer(final), {
    found: false,
    answer: "partial",
    conversations: [citation],
  });
  assert.deepEqual(reports.blindAnswer(null), { found: null, answer: null, conversations: null });
});
