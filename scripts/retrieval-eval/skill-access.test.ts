import assert from "node:assert/strict";
import { test } from "node:test";
import { auditTool } from "./shell-audit.ts";
import { score, type Event } from "./agent-score.ts";

const marker = "Catch indexes local agent sessions";
const skill = "/trial/home/.codex/skills/catch/SKILL.md";
function observe(
  name: string,
  input: Record<string, unknown>,
  content = marker,
  is_error = false,
  base = "/trial",
) {
  const events: Event[] = [
    { type: "assistant", message: { content: [{ type: "tool_use", id: "tool", name, input }] } },
    { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "tool", content, is_error }] } },
  ];
  return score(events, {
    task: { id: "skill", question: "", answer: "", kind: "exact", language: "en", evidence: [] },
    group: "C2",
    repeat: 1,
    sessions: new Set(),
    boundaries: [],
    written: [],
    stopped: null,
    work: base + "/work",
    skillPath: base + "/home/.codex/skills/catch/SKILL.md",
  }).skill;
}
test("quoted instructions from history or a different file do not prove Skill discovery", () => {
  assert.equal(observe("Bash", { command: "catch messages test" }), "unobserved");
  assert.equal(observe("Read", { file_path: "/other/skills/catch/SKILL.md" }), "unobserved");
  assert.equal(observe("Bash", { command: "cat " + skill + "; catch messages test" }), "attempted");
});
test("Grep must return Skill content, not just a matching filename", () => {
  assert.equal(observe("Grep", { path: skill, output_mode: "content" }), "read");
  assert.equal(observe("Grep", { path: skill }, skill), "attempted");
  assert.equal(observe("Grep", { path: "/other", output_mode: "content" }), "unobserved");
});
test("failed glob and relative reads still show attempts", () => {
  for (const command of [
    "cd ../home/.codex/skills/catch && cat SKILL.md",
    "cat ~/.codex/skills/*/SKILL.md",
    'cat "$CODEX_HOME/skills/catch/SKILL.md"',
  ]) {
    assert.equal(observe("Bash", { command }, "error", true), "attempted", command);
    assert.equal(observe("Bash", { command }), "read", command);
  }
});

test("only a file operand can show a Skill attempt and mixed output cannot prove a read", () => {
  for (const command of [
    "cd ../home/.codex/skills/catch && printf '%s\\n' SKILL.md",
    "echo " + skill,
    "f() { cat " + skill + "; }",
    "rg '" + skill + "' .",
    "cat '../home/.codex/skills/catch/*'",
    "ls " + skill,
  ])
    assert.equal(observe("Bash", { command }), "unobserved", command);
  for (const command of [
    "cat " + skill + "; cat other.txt",
    "cat " + skill + " other.txt",
    "cat " + skill + " && echo '" + marker + "'",
  ])
    assert.equal(observe("Bash", { command }), "attempted", command);
  assert.equal(observe("Bash", { command: "cat < " + skill }), "read");
});
test("active shell patterns can name the Skill without spelling the extension", () => {
  for (const glob of ["*", "*.md", "SKILL.*", "SKILL.??", "[S]KILL.md"]) {
    const command = "cat ~/.codex/skills/catch/" + glob;
    assert.equal(observe("Bash", { command }), "read", command);
    assert.equal(observe("Bash", { command }, "error", true), "attempted", command);
  }
});
test("directory Grep ties the path and matching instruction to a single result", () => {
  const input = { path: "/trial/home/.codex/skills", output_mode: "content" };
  for (const prefix of [skill, "catch/SKILL.md", "../home/.codex/skills/catch/SKILL.md"])
    assert.equal(observe("Grep", input, prefix + ":8:" + marker), "read", prefix);
  assert.notEqual(observe("Grep", input, skill + ":1:other\nother.txt:2:" + marker), "read");
  assert.notEqual(observe("Grep", input, skill + ".bak:8:" + marker), "read");
  assert.notEqual(observe("Grep", input, marker), "read");
});

test("stdin-only stages preserve a single source and explicit files override unused stdin", () => {
  for (const command of [
    "cat " + skill + " | head -80",
    "cat " + skill + " | head -n 80 | grep Catch",
    "cat < " + skill + " | cut -f 1",
  ])
    assert.equal(observe("Bash", { command }), "read", command);
  for (const command of [
    "cat history.txt < " + skill,
    "cat " + skill + " | head history.txt",
    "cat < " + skill + " < history.txt",
    "printf hello < " + skill,
  ])
    assert.notEqual(observe("Bash", { command }), "read", command);
});
test("reader options and fold keep a single file operand", () => {
  for (const reader of [
    "cut -f 1",
    "cut -f1",
    "cut --fields 1",
    "sort -k 1",
    "sort -k1",
    "fold -s",
    "fold -w 100",
  ])
    assert.equal(observe("Bash", { command: reader + " " + skill }), "read", reader);
});
test("invoke local functions only at the call and guard recursion", () => {
  assert.equal(observe("Bash", { command: "show() { cat " + skill + "; }; show" }), "read");
  assert.deepEqual(auditTool("lookup() { catch search query; }; lookup").calls, [["search", "query"]]);
  assert.equal(auditTool("lookup() { lookup; }; lookup").incomplete, true);
});
test("unmodeled file readers need manual review", () => {
  assert.equal(auditTool("custom-reader " + skill).incomplete, true);
});
test("installed and observed paths use the same Unicode normalization", () => {
  const base = "/trie\u0301al";
  const path = base + "/home/.codex/skills/catch/SKILL.md";
  assert.equal(observe("Read", { file_path: path.normalize("NFC") }, marker, false, base), "read");
  assert.equal(
    observe("Grep", { path: base + "/home", output_mode: "content" }, path + ":8:" + marker, false, base),
    "read",
  );
});

test("generated pipeline text and ignored stdin are not evidence of a read", () => {
  const generated = "head -c 1 " + skill + " | awk '{print \"" + marker + "\"}'";
  assert.equal(observe("Bash", { command: generated }), "attempted");
  assert.equal(auditTool(generated).incomplete, true);
  for (const command of [
    "cat history.txt < " + skill,
    "cat < " + skill + " < history.txt",
    "echo string < " + skill,
  ])
    assert.equal(observe("Bash", { command }), "attempted", command);
  for (const command of ["{ cat; } < " + skill, "(cat) < " + skill])
    assert.equal(observe("Bash", { command }), "read", command);
});
test("shell bindings stay local to child scopes", () => {
  assert.deepEqual(auditTool("(lookup() { catch search query; }); lookup").calls, []);
  assert.deepEqual(
    auditTool("lookup() { catch search outer; }; (lookup() { catch search inner; }; lookup); lookup").calls,
    [
      ["search", "inner"],
      ["search", "outer"],
    ],
  );
});
test("function readers inherit stdin and literal positional parameters", () => {
  for (const command of [
    'show() { cat "$1"; }; show ' + skill,
    "show() { cat; }; show < " + skill,
    'show() { cat "$@"; }; show ' + skill,
  ])
    assert.equal(observe("Bash", { command }), "read", command);
  assert.equal(auditTool('show() { cat "$1"; }; show "$unknown"').incomplete, true);
});
test("combined options consume their value before grep's pattern", () => {
  for (const flags of ["-inC 2", "-inC2", "-in -C 2", "-inC 2 -e"])
    assert.equal(observe("Bash", { command: "grep " + flags + " Catch " + skill }), "read", flags);
});

test("all filter programs must preserve output, including bundled replacement flags", () => {
  for (const filter of [
    "sed -n -e 's/.*/" + marker + "/' -e '1p'",
    "rg -or'" + marker + "' .",
    "sed -e 1p -f rewrite.sed",
    "rg --replace='" + marker + "' .",
  ]) {
    const command = "head -n 1 " + skill + " | " + filter;
    assert.equal(observe("Bash", { command }), "attempted", filter);
    assert.equal(auditTool(command).incomplete, true);
  }
  assert.equal(observe("Bash", { command: "sed -n -e 1p -e 7,10p " + skill }), "read");
});
test("shift and set affect forwarded arguments only in their own frame", () => {
  for (const cmd of ["shift", "set -- actual", "shift 1", "(shift); shift"]) {
    const audit = auditTool("lookup() { " + cmd + '; catch search "$1"; }; lookup ignored actual');
    assert.deepEqual(audit.calls, [["search", "actual"]], cmd);
    assert.equal(audit.incomplete, false);
  }
});
test("unresolved word splitting or filename expansion leaves bindings for manual review", () => {
  for (const cmd of [
    'lookup() { catch search "$1"; }; lookup *.md',
    'lookup() { catch search $1; }; lookup "two words"',
    'lookup() { shift "$n"; catch search "$1"; }; lookup a b',
  ])
    assert.equal(auditTool(cmd).incomplete, true, cmd);
  assert.deepEqual(auditTool('lookup() { catch search "$1"; }; lookup "two words"').calls, [
    ["search", "two words"],
  ]);
});

test("conditional positional changes cannot silently select another executable", () => {
  for (const mutation of [
    "if false; then shift; fi",
    'test -n "$flag" && shift',
    "while false; do shift; done",
    "if false; then set -- catch; fi",
  ]) {
    const audit = auditTool("f() { " + mutation + '; "$1" search query; }; f echo catch');
    assert.deepEqual(audit.calls, [], mutation);
    assert.equal(audit.incomplete, true, mutation);
  }
});
test("known leading arguments survive an unbounded suffix", () => {
  const audit = auditTool('f() { "$1" search query; }; f catch *.md');
  assert.deepEqual(audit.calls, [["search", "query"]]);
  assert.equal(audit.incomplete, true);
});
test("trial paths resolve inside a function while unquoted IFS splitting needs review", () => {
  assert.equal(
    observe("Bash", { command: 'show() { cat "$CODEX_HOME/skills/catch/SKILL.md"; }; show' }),
    "read",
  );
  assert.equal(auditTool("f() { IFS=:; catch $1; }; f search:--help").incomplete, true);
});
test("explicit sed programs apply even after the first operand", () => {
  assert.notEqual(observe("Bash", { command: "sed -n p -e p " + skill + " | head -n 1" }), "read");
});

test("overridden trial variables cannot prove access to the installed Skill", () => {
  for (const prefix of ['CODEX_HOME="$TMPDIR" ', "export CODEX_HOME=/other; ", "unset CODEX_HOME; "]) {
    const command = 'show() { cat "$CODEX_HOME/skills/catch/SKILL.md"; }; ' + prefix + "show";
    assert.notEqual(observe("Bash", { command }), "read", command);
    assert.equal(auditTool(command).incomplete, true);
  }
});
test("ambiguous local definitions and possible early returns cannot prove a Catch call", () => {
  for (const command of [
    "if true; then catch() { :; }; fi; catch search query",
    'f() { if true; then return; fi; shift; "$1" search query; }; f echo catch',
    "f() { return; catch search query; }; f",
  ]) {
    const audit = auditTool(command);
    assert.deepEqual(audit.calls, [], command);
    assert.equal(audit.incomplete, true);
  }
  assert.deepEqual(auditTool("if true; then catch() { :; }; fi; command catch search query").calls, [
    ["search", "query"],
  ]);
});

test("changed roots never identify the original Skill, even for attempts or wrapped shells", () => {
  const read = 'cat "$CODEX_HOME/skills/catch/SKILL.md"';
  for (const command of [
    "CODEX_HOME=/other; " + read,
    'CODEX_HOME=/other; cat < "$CODEX_HOME/skills/catch/SKILL.md"',
    "show() { " + read + "; }; CODEX_HOME=/other show",
    ...[
      "/usr/bin/env CODEX_HOME=/other",
      "command env --unset=CODEX_HOME",
      "env -u CODEX_HOME",
      "env -i",
    ].map((env) => env + " /bin/sh -c '" + read + "'"),
  ]) {
    assert.equal(observe("Bash", { command }), "unobserved", command);
    assert.equal(auditTool(command).incomplete, true, command);
  }
  for (const pre of ["setup() { HOME=/other; }; ", "CODEX_HOME=/other; ", "export HOME=/other; "])
    assert.equal(observe("Bash", { command: pre + "cat " + skill }), "read", pre);
});
test("return stops command and redirect attribution without losing possible shadowing", () => {
  for (const command of [
    "f() { if false; then return; fi; catch() { :; }; }; f; catch search query",
    "f() { command return; catch search query; }; f",
  ])
    assert.deepEqual(auditTool(command).calls, [], command);
  assert.equal(observe("Bash", { command: "f() { return; cat < " + skill + "; }; f" }), "unobserved");
});
test("rg color values are separate from file inputs", () => {
  assert.equal(
    observe("Bash", { command: "rg --color never 'Catch indexes local agent sessions' " + skill }),
    "read",
  );
  assert.equal(observe("Bash", { command: "rg --color never '" + skill + "' ." }), "unobserved");
});

test("possible assignments and loop iterators invalidate the trial root", () => {
  const read = 'cat "$CODEX_HOME/skills/catch/SKILL.md"';
  for (const command of [
    "setup() { if false; then return; fi; CODEX_HOME=/other; }; setup; " + read,
    "for CODEX_HOME in /other; do " + read + "; done",
    "for CODEX_HOME in /other; do :; done; " + read,
  ])
    assert.equal(observe("Bash", { command }), "unobserved", command);
});
test("a local assignment does not escape the function or mask a preceding outer change", () => {
  const read = 'cat "$CODEX_HOME/skills/catch/SKILL.md"';
  assert.equal(observe("Bash", { command: "setup() { local CODEX_HOME=/other; }; setup; " + read }), "read");
  assert.equal(
    observe("Bash", { command: "setup() { CODEX_HOME=/other; local CODEX_HOME=/local; }; setup; " + read }),
    "unobserved",
  );
});

test("writes through helper calls or unset after a possible return invalidate the caller", () => {
  const read = 'cat "$CODEX_HOME/skills/catch/SKILL.md"';
  for (const write of ["unset CODEX_HOME", "helper"]) {
    const command =
      "helper() { CODEX_HOME=/other; }; setup() { if false; then return; fi; " +
      write +
      "; }; setup; " +
      read;
    assert.equal(observe("Bash", { command }), "unobserved", command);
  }
});
test("global writes survive nested local shadows", () => {
  const read = 'cat "$CODEX_HOME/skills/catch/SKILL.md"';
  for (const write of ["declare -g CODEX_HOME=/other", "helper"]) {
    const command =
      "helper() { declare -g CODEX_HOME=/other; }; setup() { local CODEX_HOME=/local; " +
      write +
      "; }; setup; " +
      read;
    assert.equal(observe("Bash", { command }), "unobserved", command);
  }
});

test("quoted declaration options apply to global assignments, not their values", () => {
  const read = 'cat "$CODEX_HOME/skills/catch/SKILL.md"';
  for (const write of [
    "declare '-g' CODEX_HOME=/other",
    "typeset -'g'x -- 'CODEX_HOME=/other'",
    'declare "-g" "CODEX_HOME=$HOME"',
    "declare \\-g CODEX_HOME=/other",
  ]) {
    const command = "setup() { local CODEX_HOME=/local; " + write + "; }; setup; " + read;
    assert.equal(observe("Bash", { command }), "unobserved", command);
  }
  const command = "setup() { declare CODEX_HOME='-g'; }; setup; " + read;
  assert.equal(observe("Bash", { command }), "read");
});

for (const [declaration, expected] of [
  ["setup() { declare -g +g CODEX_HOME=/other; }; setup", "unobserved"],
  ["declare -p 'CODEX_HOME' >/dev/null", "read"],
  ["declare 'CODEX_HOME[0]=/other'", "unobserved"],
  ['setup() { declare "$1" CODEX_HOME=/other; }; setup -g', "unobserved"],
]) {
  test("trial directory after " + declaration, () => {
    const command = declaration + '; cat "$CODEX_HOME/skills/catch/SKILL.md"';
    assert.equal(observe("Bash", { command }), expected);
  });
}

test("local -g and forwarded declaration arguments update the caller's trial paths", () => {
  const read = '; cat "$CODEX_HOME/skills/catch/SKILL.md"';
  for (const setup of [
    "setup() { local -g CODEX_HOME=/other; }; setup",
    'setup() { declare "$@"; }; setup -g CODEX_HOME=/other',
    'setup() { shift; typeset "${@}"; }; setup ignored -g -- "CODEX_HOME=/other dir"',
    'setup() { declare "$@"; }; setup -g "$unknown"',
  ])
    assert.equal(observe("Bash", { command: setup + read }), "unobserved", setup);
  for (const setup of [
    'setup() { declare "$@"; }; setup CODEX_HOME=/other',
    'setup() { declare "$@"; }; setup -p CODEX_HOME',
    'setup() { declare "$@" CODEX_HOME=/other; }; setup',
  ])
    assert.equal(observe("Bash", { command: setup + read }), "read", setup);
});

test("top-level positionals survive subshells and function scopes", () => {
  const read = '; cat "$CODEX_HOME/skills/catch/SKILL.md"';
  assert.equal(observe("Bash", { command: 'set -- CODEX_HOME=/other; declare "$@"' + read }), "unobserved");
  const setup = "set -- ignored A=1; shift; (set -- CODEX_HOME=/other); f() { set -- CODEX_HOME=/other; }; f";
  assert.equal(observe("Bash", { command: setup + '; declare "$@"' + read }), "read");
});

test("forwarding quoted lists preserves multiple, empty, and absent arguments", () => {
  const read = '; cat "$CODEX_HOME/skills/catch/SKILL.md"';
  for (const body of ['inner "$@"', 'set -- "$@"; inner "$@"']) {
    const setup = 'inner() { declare "$@"; }; outer() { ' + body + "; }; outer A=1 B=2";
    assert.equal(observe("Bash", { command: setup + read }), "read");
  }
  for (const [args, value] of [
    ["", "end"],
    ['""', ""],
  ]) {
    const trace = 'inner() { catch search "$1"; }; outer() { inner "$@" end; }; outer ' + args;
    assert.deepEqual(auditTool(trace).calls, [["search", value]]);
  }
});

test("shift cannot erase an unknown-length tail", () => {
  for (const body of ["set -u; shift", "shift; shift"]) {
    const command =
      "f() { " +
      body +
      '; declare "$@"; }; f ' +
      (body.startsWith("set") ? "ignored -g CODEX_HOME=/other" : "ignored $args") +
      '; cat "$CODEX_HOME/skills/catch/SKILL.md"';
    assert.equal(observe("Bash", { command }), "unobserved");
  }
});

test("a declaration after -- cannot acquire global scope from an unknown argument", () => {
  const command = 'name=A=1; f() { declare -- "$1"; }; f "$name"; cat "$CODEX_HOME/skills/catch/SKILL.md"';
  // The path is known, but the unresolved argument still requires manual review.
  assert.equal(observe("Bash", { command }), "attempted");
  assert.equal(auditTool(command).incomplete, true);
});

test("a dynamic declaration name can change roots while a dynamic value preserves the name", () => {
  const read = '; cat "$CODEX_HOME/skills/catch/SKILL.md"';
  const setup = 'f() { declare -g "${1:-A=1}"; }; f CODEX_HOME=/other';
  assert.equal(observe("Bash", { command: setup + read }), "unobserved");
  assert.equal(observe("Bash", { command: 'declare "A=$unknown"' + read }), "read");
});

test("bare set can print the marker but keeps the caller's arguments", () => {
  const command = "label='" + marker + "'; set -- " + skill + '; set; head -c 0 "$1"';
  assert.equal(observe("Bash", { command }), "attempted");
});

test("a child shell receives arguments after its command name", () => {
  const script = 'f() { catch search "$1"; }; f "$@" fallback';
  for (const command of [
    "bash -c '" + script + "' _ needle",
    "bash -s -- needle <<'EOF2'\n" + script + "\nEOF2",
  ])
    assert.deepEqual(auditTool(command).calls, [["search", "needle"]], command);
  assert.equal(auditTool("bash -c '" + script + "' _ $unknown").incomplete, true);
});

test("final commands consume quoted positional lists with literal file boundaries", () => {
  assert.deepEqual(auditTool('set -- search --help; catch "$@"').calls, [["search", "--help"]]);
  assert.equal(observe("Bash", { command: "set -- /other.md " + skill + '; cat "$@"' }), "attempted");
  assert.equal(
    observe("Bash", { command: "set -- '" + skill.replace("catch/", "*/") + `'; cat "$@"` }),
    "unobserved",
  );
});

test("an absent quoted positional is an empty field unless nounset applies", () => {
  const command = 'outer() { inner "$1" end; }; inner() { catch search "$2"; }; outer';
  assert.deepEqual(auditTool(command).calls, [["search", "end"]]);
  for (const script of ["set -u; " + command, 'set -u; catch "$1"', "bash -uc 'catch \"$1\"'"]) {
    const audit = auditTool(script);
    assert.equal(audit.incomplete, true);
    assert.deepEqual(audit.calls, []);
  }
});

test("a fatal argument expansion prevents the command's redirects from opening", () => {
  const command = 'set -u; echo "$1" < ' + skill + "; cat " + skill;
  assert.equal(observe("Bash", { command }), "unobserved");
});

test("the first open is still an attempt when the next redirect fails", () => {
  assert.equal(observe("Bash", { command: "set -u; cat < " + skill + ' < "$1"' }), "attempted");
});

test("redirects only match wildcards present outside quotes", () => {
  const wildcard = skill.replace("catch/", "*/");
  for (const path of ["'" + wildcard + "'", wildcard.replace("*", "\\*")])
    assert.equal(observe("Bash", { command: "printf hello < " + path }), "unobserved");
  assert.equal(observe("Bash", { command: "printf hello < " + wildcard }), "attempted");
});

test("untouched scalar paths survive empty loops and scoped changes", () => {
  for (const setup of [
    "for CODEX_HOME in; do :; done",
    "set --; for CODEX_HOME; do :; done",
    'set --; for CODEX_HOME in "$@"; do :; done',
    "CODEX_HOME[2]=/tmp",
    "f() { if test -n yes; then local CODEX_HOME=/tmp; fi; }; f",
    "unset() { :; }; unset CODEX_HOME",
  ]) {
    const command = setup + '; cat "$CODEX_HOME/skills/catch/SKILL.md"';
    assert.equal(observe("Bash", { command }), "read", setup);
  }
});

test("skipped directory changes preserve a following relative read", () => {
  for (const prefix of [
    "false && cd elsewhere",
    "true || cd elsewhere",
    "f() { return; cd elsewhere; }; f",
  ]) {
    const audit = auditTool(prefix + "; cat ../home/.codex/skills/catch/SKILL.md");
    assert(audit.paths.has("../home/.codex/skills/catch/SKILL.md"), prefix);
  }
});

test("a predicate diagnostic is not a Skill read", () => {
  for (const predicate of ["test '" + marker + "' -eq 1", "[ '" + marker + "' -eq 1 ]"])
    assert.equal(observe("Bash", { command: predicate + "; head -c 0 " + skill }), "attempted");
  assert.equal(observe("Bash", { command: "[ -f " + skill + " ] && cat " + skill }), "read");
});
