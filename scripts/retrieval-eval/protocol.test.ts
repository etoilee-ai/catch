import assert from "node:assert/strict";
import { test } from "node:test";
import { planOptions } from "./protocol.ts";
import { prompt } from "./agent-prompt.ts";

test("a preflight cannot authorize a paid job or silently drop an arm", () => {
  const options = planOptions(["pilot"]);
  assert.equal(options.paid, false);
  assert.deepEqual(options.groups, ["A", "B", "C1", "C2", "D"]);
  assert.equal(options.repeat, 3);
  for (const args of [
    ["--scale", "-1"],
    ["--repeat", "0"],
    ["--jobs", "NaN"],
    ["--groups", "B,B"],
    ["--groups", "C3"],
    ["--preflight", "--run-paid"],
    ["--agent", "codex", "--budget", "5"],
    ["--run-paid", "--agent", "both"],
  ]) {
    assert.throws(() => planOptions(["pilot", ...args]));
  }
});
test("the implicit Skill group gets no instruction beyond CLI help", () => {
  const task = { id: "t", question: "Why?", language: "en", answer: "", evidence: [], kind: "decision" };
  assert.equal(prompt("C2", task, true), prompt("B", task, true));
  assert.match(prompt("C1", task, true), /SKILL.md/);
});

test("preflight is the default for both clients, including a one-question selection", () => {
  for (const agent of ["claude", "codex"]) {
    const args = ["pilot", "--agent", agent, "--tasks", "pilot-01", "--repeat", "1"];
    assert.equal(planOptions(args).paid, false);
    assert.equal(planOptions([...args, "--run-paid"]).paid, true);
    assert.throws(() => planOptions([...args, "--resume", "run-123456"]));
  }
});
