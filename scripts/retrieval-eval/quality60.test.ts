import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { frozenTasks, quality } from "./quality60.ts";
import { boundaries } from "./agent-score.ts";

function lines(file: string) {
  return readFileSync(join(quality, file), "utf8").trimEnd().split(/\r?\n/).slice(1);
}

const localInputs = {
  skip:
    !["tasks.json", "protocol.md", "corpus.json", "frozen.sha256", "paired.csv", "evidence.csv"].every(
      (file) => existsSync(join(quality, file)),
    ) && "Requires local SWE-chat annotations and results",
};

test("both arms account for every frozen fact, including the one equivalent passage", localInputs, () => {
  const tasks = frozenTasks();
  const evidence = lines("evidence.csv");
  const checks = new Map<string, number>();
  let offset = 0;
  for (const task of tasks)
    for (const arm of ["CLI", "Markdown"]) {
      for (const [i, group] of task.evidence.entries()) {
        const [id, n, method, session, message, event, check] = evidence[offset++].split(",");
        assert.deepEqual([id, Number(n), method], [task.id, i + 1, arm]);
        assert(group.some((e) => e.session === session && e.message === Number(message)));
        assert.match(event, /^item_\d+$/);
        checks.set(check, (checks.get(check) ?? 0) + 1);
      }
    }
  assert.equal(checks.get("source line"), 259);
  assert.equal(checks.get("equivalent output verified manually"), 1);
  assert.equal(checks.get("split source line verified manually"), 2);
  assert.equal(offset, 262);
  assert.equal(evidence.length, offset);
});

test("the paired grades and token totals reproduce the published comparison", localInputs, () => {
  const tasks = frozenTasks(),
    pairs = lines("paired.csv");
  assert.equal(pairs.length, tasks.length);
  let markdownComplete = 0;
  let cli = 0,
    markdown = 0;
  for (const [i, task] of tasks.entries()) {
    // The free-form review after the time columns may itself contain commas.
    const question = /[",]/.test(task.question)
      ? '"' + task.question.replaceAll('"', '""') + '"'
      : task.question;
    const prefix = [i + 1, task.kind, question, ""].join(",");
    assert(pairs[i].startsWith(prefix), "Paired table differs from frozen tasks");
    const [cliGrade, markdownGrade, cliCites, markdownCites, , , cliTokens, markdownTokens] = pairs[i]
      .slice(prefix.length)
      .split(",");
    assert.deepEqual([cliGrade, cliCites, markdownCites], ["F", "True", "True"]);
    assert(markdownGrade === "F" || markdownGrade === "P");
    if (markdownGrade === "F") markdownComplete++;
    cli += Number(cliTokens);
    markdown += Number(markdownTokens);
  }
  assert.equal(markdownComplete, 59);
  assert.deepEqual([cli, markdown], [3884728, 3455194]);
});

test("ordinary Markdown searches stay in group D while the CLI and databases cross its boundary", () => {
  const rules = boundaries("D", "/repo");
  const outside = (command: string) => rules.some((rule) => rule.pattern.test(command));
  assert(!outside("rg timeout library"));
  assert(outside("cd work && catch search timeout"));
  assert(outside("sqlite3 index.db '.tables'"));
});
