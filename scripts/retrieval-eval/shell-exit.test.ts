import assert from "node:assert/strict";
import { test } from "node:test";
import { auditShell, auditTool } from "./shell-audit.ts";
import { matchesPath } from "./shell-arguments.ts";

const fn = 'f() { return 0 > ""; catch inside; }; ';
test("Bash clears errexit for command substitutions unless inherited", () => {
  assert.deepEqual(auditShell("bash -ec '" + fn + "result=$(f)'").calls, [["inside"]]);
  for (const mode of ["-O inherit_errexit", "-o posix", "--posix"])
    assert.deepEqual(auditShell("bash " + mode + " -ec '" + fn + "result=$(f)'").calls, []);
});
test("foreground subshells can terminate an errexit caller", () => {
  assert.deepEqual(auditShell("set -e; " + fn + "(f); catch after").calls, []);
  assert.deepEqual(auditShell("set -e; " + fn + "(f) || :; catch after").calls, [["inside"], ["after"]]);
});
test("known nonzero function returns propagate to untested callers", () => {
  const fail = "set -e; f() { return 1; }; ";
  assert.deepEqual(auditShell(fail + "f; catch after").calls, []);
  assert.deepEqual(auditShell(fail + "f || :; catch after").calls, [["after"]]);
  assert.deepEqual(auditShell(fail.replace("return 1", "return 0") + "f; catch after").calls, [["after"]]);
});
test("leaving the home directory preserves literal trial path components", () => {
  const audit = auditTool("cat ~/../work/files/*.md", "/tmp/run[1]/work");
  assert(matchesPath("files/a.md", [...audit.patterns][0]));
});

test("explicit inheritance can be set or cleared before substitution", () => {
  for (const option of ["set -o posix", "shopt -s inherit_errexit"]) {
    assert.deepEqual(auditShell("set -e; " + option + "; " + fn + "result=$(f)").calls, []);
  }
  assert.deepEqual(auditShell("set -e; set -- -o posix; " + fn + "result=$(f)").calls, [["inside"]]);
});

test("only the last substitution sets the status of a bare assignment", () => {
  const setup = "set -e; f() { return 1; }; g() { return 0; }; ";
  for (const command of ["a=$(f)", 'a="$(g)$(f)"', "a=$(g) b=$(f)"])
    assert.deepEqual(auditShell(setup + command + "; catch after").calls, [], command);
  for (const command of ["a=$(f) b=$(g)", 'echo "$(f)"', "a=$(f) || :", 'a="$(f; echo ok)"'])
    assert.deepEqual(auditShell(setup + command + "; catch after").calls, [["after"]], command);
});
test("invalid numeric return statuses fail under errexit", () => {
  for (const status of ["bad", "1 2", "18446744073709551616"])
    assert.deepEqual(auditShell("set -e; f() { return " + status + "; }; f; catch after").calls, [], status);
});
test("literal failure status survives an assignment but not a successful utility", () => {
  assert.deepEqual(auditShell("set -e; result=$(false); catch after").calls, []);
  assert.deepEqual(auditShell("set -e; echo $(false); catch after").calls, [["after"]]);
  assert.deepEqual(auditShell("set -e; false() { :; }; result=$(false); catch after").calls, [["after"]]);
});

test("an uncertain conditional arm cannot stop every path", () => {
  const run = (branch: string) =>
    auditShell("set -e; if test -f missing; then " + branch + "; fi; catch after");
  assert.deepEqual(run("false; catch dead").calls, [["after"]]);
  assert.deepEqual(run("false; else false").calls, []);
  assert(run("false").incomplete);
});
test("assignment status respects pipelines, function bodies, negation and bare returns", () => {
  const check = (cmd: string) => auditShell("set -e; f() { " + cmd + "; }; result=$(f); catch after").calls;
  for (const cmd of ["! true", "true | false", "false", "false; return", "! :"])
    assert.deepEqual(check(cmd), [], cmd);
  for (const cmd of ["! false", "false | true", "true; return", "! unknown"])
    assert.deepEqual(check(cmd), [["after"]], cmd);
});

test("an unconditional final search after set -e needs no reachability review", () => {
  for (const cmd of [
    "set -e; catch search needle",
    "set -eu; :; catch search needle",
    "bash -ec 'catch search needle'",
  ])
    assert.deepEqual(auditShell(cmd), { calls: [["search", "needle"]], incomplete: false }, cmd);
  assert(auditShell("set -e; unknown; catch after").incomplete);
});
test("a halted arm supplies its failure even with skipped trailing statements", () => {
  for (const cmd of [
    "if true; then false; echo later; fi",
    "if false; then :; else false; echo later; fi",
    "if test -f x; then false; echo a; else false; echo b; fi",
  ])
    assert.deepEqual(auditShell("set -e; " + cmd + "; catch after").calls, [], cmd);
});
test("a short-circuit status reaches an assignment without exiting the list itself", () => {
  assert.deepEqual(auditShell("set -e; false && :; catch after").calls, [["after"]]);
  assert.deepEqual(auditShell("set -e; result=$(false && :); catch after").calls, []);
  assert.deepEqual(auditShell("set -e; result=$(true || false); catch after").calls, [["after"]]);
});
