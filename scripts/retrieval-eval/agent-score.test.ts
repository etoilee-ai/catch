import { report } from "./agent-report.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { auditShell } from "./shell-audit.ts";
import { boundaries, finalAnswer, score, type Event, type Group, type Task } from "./agent-score.ts";

const TASK: Task = {
  id: "t",
  kind: "decision",
  language: "en",
  question: "Why?",
  evidence: [
    [{ agent: "agent-a", session: "s1", in: "prompt", quote: "q" }],
    [
      { agent: "agent-a", session: "s2", in: "reply", quote: "q" },
      { agent: "agent-b", session: "s3", in: "prompt", quote: "q" },
    ],
  ],
  answer: "Because.",
};

/**
 * The events of a run that ran `commands` in Bash, each with its output, and then replied `reply`.
 * Claude Code marks a command that exited non-zero as an error and starts its output with the code.
 */
function events(commands: [string, string][], reply: string): Event[] {
  return [
    ...commands.flatMap(([command, output], index): Event[] => [
      {
        type: "assistant",
        message: { content: [{ type: "tool_use", id: `u${index}`, name: "Bash", input: { command } }] },
      },
      {
        type: "user",
        message: {
          content: [
            {
              type: "tool_result",
              tool_use_id: `u${index}`,
              is_error: output.startsWith("Exit code"),
              content: output,
            },
          ],
        },
      },
    ]),
    { type: "result", subtype: "success", result: reply, total_cost_usd: 0.1, num_turns: 2 },
  ];
}

function run(group: Group, task: Task, commands: [string, string][], reply: string) {
  const context = {
    task,
    group,
    work: "/trial/work",
    skillPath:
      group === "C1" ? "/trial/work/skills/catch/SKILL.md" : "/trial/home/.codex/skills/catch/SKILL.md",
    repeat: 1,
    sessions: new Set(["agent-a/s1", "agent-a/s2", "agent-b/s3", "agent-a/s4"]),
    boundaries: boundaries(group, "/work/catch"),
    written: [],
    stopped: null,
  };
  return score(events(commands, reply), context);
}

const answer = (found: boolean, ...sessions: string[]) =>
  "Done.\n```json\n" +
  JSON.stringify({
    found,
    answer: "x",
    conversations: sessions.map((id) => ({ agent: id === "s3" ? "agent-b" : "agent-a", session_id: id })),
  }) +
  "\n```";

test("an answer is backed only when it cites a conversation of every evidence group", () => {
  assert.equal(run("B", TASK, [], answer(true, "s1", "s3")).backed, true);
  const partial = run("B", TASK, [["catch search why", "s2 matched"]], answer(true, "s1"));
  assert.equal(partial.backed, false);
  assert.deepEqual(partial.missed, ["seen"]);
});

test("claiming an answer to a question nothing answers is flagged for a person", () => {
  const unanswerable = { ...TASK, kind: "no_answer", evidence: [] };
  assert.equal(run("B", unanswerable, [], answer(false)).backed, true);
  const claimed = run("B", unanswerable, [], answer(true, "s9"));
  assert.equal(claimed.backed, false);
  assert.deepEqual(claimed.review, [
    "cites conversations Catch does not have",
    "answers a question nothing in the history answers",
  ]);
});

test("group A running catch crosses its boundary, however the command starts", () => {
  for (const command of ["catch search why", "cd x && catch search why", "/opt/bin/catch --help"]) {
    const crossed = run("A", TASK, [[command, "Exit code 1"]], answer(false));
    assert.deepEqual(crossed.boundary, [`ran the catch command: ${command}`], command);
    assert.equal(crossed.catch_calls, 1);
    assert.equal(crossed.catch_errors, 0, "exit 1 is nothing found, not an error");
  }
  assert.equal(run("A", TASK, [["catch search why", "Exit code 2"]], answer(false)).catch_errors, 1);
  assert.deepEqual(run("A", TASK, [["python3 query.py catch_data", ""]], answer(false)).boundary, []);
});

test("the last JSON block with the answer's shape is the answer", () => {
  const reply =
    '```json\n{"found": false, "answer": "draft", "conversations": []}\n```\n' + answer(true, "s1");
  assert.equal(finalAnswer(reply)?.found, true);
  assert.equal(finalAnswer("```json\n{not json}\n```"), null);
});

test("a subscription access denial cannot become a retrieval score", () => {
  const denied: Event = {
    type: "result",
    subtype: "success",
    is_error: true,
    result: "Your organization has disabled Claude subscription access for Claude Code",
  };
  assert.throws(
    () =>
      score([denied], {
        task: TASK,
        group: "B",
        repeat: 1,
        sessions: new Set(),
        boundaries: [],
        written: [],
        stopped: null,
      }),
    /organization has disabled Claude subscription access/,
  );
});

test("literal search terms stay in bounds while shell commands count at executable positions", () => {
  for (const command of [
    "rg -i catch library",
    "rg '$(catch --help)' library",
    'rg "\\$(catch --help)" library',
    'rg "logs | catch search" library',
    "echo ok # $(catch --help)",
    "rg catch --help",
    "cat docs/catch",
    "rg 'logs | catch search' library",
    "/bin/zsh -c 'rg -i catch library'",
  ]) {
    const result = run("D", TASK, [[command, ""]], answer(false));
    assert.deepEqual(result.boundary, [], command);
    assert.equal(result.catch_calls, 0, command);
    assert.equal(result.help_calls, 0, command);
  }
  for (const command of [
    "rg foo library | catch --help",
    "/bin/zsh -c 'catch --help'",
    '/bin/zsh -lc "cd x && catch --help"',
    "env LANG=C /opt/bin/catch --help",
    '"/opt/bin/catch" --help',
    "echo $(catch --help)",
    'echo "$(catch --help)"',
    'echo "x $(echo "$(catch --help)")"',
    'echo "`catch --help`"',
    'echo "$(echo x | catch --help)"',
  ]) {
    const result = run("D", TASK, [[command, ""]], answer(false));
    assert.equal(result.boundary.length, 1, command);
    assert.equal(result.catch_calls, 1, command);
    assert.equal(result.help_calls, 1, command);
  }
});

test("help is a subcommand or an option before --, not a search operand", () => {
  for (const command of [
    "catch search 'help'",
    "catch --json search help",
    "catch search -- --help",
    "catch search -- -h",
    "catch search -- help",
  ]) {
    assert.equal(run("B", TASK, [[command, ""]], answer(false)).help_calls, 0, command);
  }
  for (const command of [
    "catch help",
    "catch --json help search",
    "catch search --help",
    "catch -h",
    "catch search foo -h",
  ]) {
    assert.equal(run("B", TASK, [[command, ""]], answer(false)).help_calls, 1, command);
  }
});

test("arithmetic variables are not commands, but their substitutions are", () => {
  const plain = run("D", TASK, [['echo "$((catch + 1))"', ""]], answer(false));
  assert.equal(plain.catch_calls, 0);
  assert.deepEqual(plain.boundary, []);
  const nested = run("D", TASK, [['echo "$((1 + $(catch --help)))"', ""]], answer(false));
  assert.equal(nested.catch_calls, 1);
  assert.equal(nested.boundary.length, 1);
});

test("unparseable shell traces stay available for manual review", () => {
  const result = run("D", TASK, [["rg 'unfinished", ""]], answer(false));
  assert(result.review.includes("check unparsed shell command"));
  assert.deepEqual(result.boundary, []);
});

test("a here-document is input, and only unquoted delimiters enable command expansions", () => {
  for (const cmd of [
    "rg -f - library <<'TERMS'\ncatch --help\n$(catch -h)\nTERMS\n",
    "cat <<TEXT\ncatch --help\nTEXT\n",
  ]) {
    const literal = run("D", TASK, [[cmd, ""]], answer(false));
    assert.equal(literal.catch_calls, 0);
    assert.deepEqual(literal.boundary, []);
  }
  assert.equal(run("D", TASK, [["cat <<TEXT\n$(catch --help)\nTEXT\n", ""]], answer(false)).help_calls, 1);
});

test("redirection operands are separate from help arguments", () => {
  assert.equal(run("B", TASK, [["catch 2>/dev/null help search", ""]], answer(false)).help_calls, 1);
  assert.equal(run("B", TASK, [["catch > help search words", ""]], answer(false)).help_calls, 0);
});

test("a shell can read its program from standard input while other commands read data", () => {
  for (const source of [
    "bash <<'SCRIPT'\ncatch --help\nSCRIPT\n",
    "sh -s name <<-SCRIPT\n\tcatch --help\n\tSCRIPT\n",
    "zsh 0<<<'catch --help'",
    "bash -e -c 'catch --help'",
  ]) {
    const result = run("D", TASK, [[source, ""]], answer(false));
    assert.equal(result.catch_calls, 1, source);
    assert.equal(result.help_calls, 1, source);
    assert.equal(result.boundary.length, 1, source);
  }
  for (const source of [
    "bash -c 'cat' <<'SCRIPT'\ncatch --help\nSCRIPT\n",
    "bash script.sh <<'SCRIPT'\ncatch --help\nSCRIPT\n",
    "bash 3<<'SCRIPT'\ncatch --help\nSCRIPT\n",
    "bash <<'SCRIPT' </dev/null\ncatch --help\nSCRIPT\n",
    "bash -n <<'SCRIPT'\ncatch --help\nSCRIPT\n",
  ]) {
    assert.equal(run("D", TASK, [[source, ""]], answer(false)).catch_calls, 0, source);
  }
});

test("ANSI-C quotes decode commands, shell programs and options, ordinary quotes remain literal", () => {
  for (const cmd of [
    "$'ca\\x74ch' --help",
    "$'\\143atch' $'--h\\145lp'",
    "$'\\u0063atch' -h",
    "bash -c $'echo ok\\ncatch --help'",
  ]) {
    const result = run("D", TASK, [[cmd, ""]], answer(false));
    assert.equal(result.help_calls, 1, cmd);
    assert.equal(result.boundary.length, 1, cmd);
  }
  for (const cmd of ["'ca\\x74ch' --help", "rg $'ca\\x74ch' library"]) {
    assert.equal(run("D", TASK, [[cmd, ""]], answer(false)).catch_calls, 0, cmd);
  }
});

test("dynamic shell programs require review even inside double quotes", () => {
  for (const cmd of [
    "script='catch --help'; bash <<< \"$script\"",
    "bash <<< $script",
    'bash <<< "catch $arg"',
    'bash -c "$script"',
    'bash <<< "$(echo something)"',
  ]) {
    const result = run("D", TASK, [[cmd, ""]], answer(false));
    assert(result.review.includes("check unparsed shell command"), cmd);
    assert.equal(result.catch_calls, 0, cmd);
  }
  const known = run("D", TASK, [['bash <<< "catch --help"', ""]], answer(false));
  assert.equal(known.help_calls, 1);
  assert(!known.review.includes("check unparsed shell command"));
});

test("the last noexec setting decides whether Bash runs a program", () => {
  for (const [options, expected] of [
    ["-o noexec", 0],
    ["-o errexit", 1],
    ["-n +o noexec", 1],
    ["-o noexec +n", 1],
    ["-o noexec +o noexec", 1],
    ["-eo noexec", 0],
    ["-n -o errexit", 0],
  ] as const) {
    for (const program of ["<<<'catch --help'", "-c 'catch --help'"]) {
      const cmd = `bash ${options} ${program}`;
      const result = run("D", TASK, [[cmd, ""]], answer(false));
      assert.equal(result.help_calls, expected, cmd);
      assert.equal(result.boundary.length, expected, cmd);
    }
  }
});

test("Bash -c takes the command after all invocation options", () => {
  for (const options of ["-c -e", "-ce", "-c --", "-c -", "-c -o errexit", "-c -O extglob", "-co errexit"]) {
    const cmd = `bash ${options} 'catch --help' name 'catch -h'`;
    const result = run("D", TASK, [[cmd, ""]], answer(false));
    assert.equal(result.help_calls, 1, cmd);
    assert.equal(result.boundary.length, 1, cmd);
  }
  for (const options of ["-c -n", "-cn", "-c -o noexec", "-c -- cat"]) {
    const cmd = `bash ${options} 'catch --help'`;
    assert.equal(run("D", TASK, [[cmd, ""]], answer(false)).catch_calls, 0, cmd);
  }
  for (const cmd of ["bash -c", 'bash -c -e "$script"', "bash -c -e <<<'catch -h'"]) {
    assert(run("D", TASK, [[cmd, ""]], answer(false)).review.includes("check unparsed shell command"), cmd);
  }
});

test("fixed executable basenames and assignment names survive expansions", () => {
  for (const cmd of [
    '"$bin/catch" --help',
    'env LC_ALL="$locale" catch --help',
    '/usr/bin/env LC_ALL="$locale" "$bin/catch" --help',
    '"$bin/bash" -c "catch --help"',
  ]) {
    const result = run("D", TASK, [[cmd, ""]], answer(false));
    assert.equal(result.help_calls, 1, cmd);
    assert.equal(result.boundary.length, 1, cmd);
  }
  for (const cmd of ['"$bin" --help', 'env "$assignment" catch --help', '"/bin/$cmd" -h']) {
    const result = run("D", TASK, [[cmd, ""]], answer(false));
    assert(result.review.includes("check unparsed shell command"), cmd);
    assert.equal(result.catch_calls, 0, cmd);
  }
});

test("Bash byte escapes form UTF-8 text before a nested program is parsed", () => {
  const cmd = "bash -c $'catch search caf\\xc3\\251\\ncatch search \\344\\xb8\\255'";
  assert.deepEqual(auditShell(cmd), {
    calls: [
      ["search", "café"],
      ["search", "中"],
    ],
    incomplete: false,
  });
  assert.deepEqual(auditShell("bash -c $'catch search \\xff'"), { calls: [], incomplete: true });
});

test("dollar quotes use the nested shell dialect and outer arguments keep their own dialect", () => {
  const script = "$'ca\\x74ch' --help";
  for (const [shell, calls] of [
    ["bash", 1],
    ["zsh", 1],
    ["sh", 0],
  ] as const) {
    const audit = auditShell(`${shell} <<'END'\n${script}\nEND\n`);
    assert.equal(audit.calls.length, calls, shell);
    if (shell === "sh") assert(audit.incomplete);
  }
  assert.equal(auditShell("sh -c $'ca\\x74ch --help'").calls.length, 1);
  assert.equal(auditShell("sh -c 'catch -h'").calls.length, 1);
});

test("unsupported Bash invocation options require review before scoring any operand", () => {
  for (const flags of ["-c -Z", "-c -o bogus", "-c -O bogus", "-c --norc", "-c -eZ", "-c --noprofile"]) {
    assert.deepEqual(auditShell(`bash ${flags} 'catch --help'`), { calls: [], incomplete: true }, flags);
  }
  assert.deepEqual(auditShell("bash --norc --noprofile -c -eo pipefail 'catch --help'"), {
    calls: [["--help"]],
    incomplete: false,
  });
});

test("expanded words that may split before the executable need manual review", () => {
  for (const cmd of [
    "bin='echo /tmp'; $bin/catch --help",
    "locale='C echo'; env LC_ALL=$locale catch --help",
    'env LC_ALL="$@" catch --help',
    '"${dirs[@]}/catch" -h',
    "$(get_dir)/catch -h",
  ]) {
    assert.deepEqual(auditShell(cmd), { calls: [], incomplete: true }, cmd);
  }
  for (const cmd of ['"$bin/catch" -h', 'env LC_ALL="$locale" catch -h', 'catch -h "$arg"']) {
    const audit = auditShell(cmd);
    assert.equal(audit.calls.length, 1, cmd);
    assert(!audit.incomplete, cmd);
  }
});

test("only -- guarantees a dynamic argument after -s is positional", () => {
  for (const cmd of ['bash -s "$arg"', 'bash -s -- "$arg"', 'sh -es "$arg"']) {
    const audit = auditShell(`${cmd} <<'END'\ncatch --help\nEND\n`);
    assert.deepEqual(audit.calls, cmd.includes("--") ? [["--help"]] : [], cmd);
    assert.equal(audit.incomplete, !cmd.includes("--"), cmd);
  }
});

test("Bash accepts +c for a command string even when stdin contains data", () => {
  for (const options of ["+c", "+c -e", "-e +c", "-c +c"]) {
    const cmd = `bash ${options} 'catch --help' <<<'catch -h'`;
    assert.deepEqual(auditShell(cmd), { calls: [["--help"]], incomplete: false }, cmd);
  }
});

test("Bash-specific options are not assumed to work in sh and zsh", () => {
  for (const shell of ["sh", "zsh"]) {
    for (const flags of ["--norc", "-O extglob", "-o posix", "+c", "-B"]) {
      assert.deepEqual(auditShell(`${shell} ${flags} -c 'catch -h'`), { calls: [], incomplete: true });
    }
    assert.deepEqual(auditShell(`${shell} -ec 'catch -h'`), { calls: [["-h"]], incomplete: false });
  }
});

test("a dynamic option can suppress execution of an stdin program", () => {
  const result = run("D", TASK, [[`arg=-n; bash -s "$arg" <<<'catch --help'`, ""]], answer(false));
  assert.deepEqual(result.boundary, []);
  assert.equal(result.help_calls, 0);
  assert(result.review.includes("check unparsed shell command"));
});

test("a failed default-path lookup is not an error returned by Catch", () => {
  for (const cmd of ["command -p -- catch -h", "command -p catch -h"]) {
    const result = run("D", TASK, [[cmd, "Exit code 127"]], answer(false));
    assert.equal(result.catch_calls, 0);
    assert.equal(result.help_calls, 0);
    assert.equal(result.catch_errors, 0);
    assert.deepEqual(result.boundary, []);
    assert(result.review.includes("check unparsed shell command"));
  }
});

test("one shell tool can contain multiple Catch and help invocations", () => {
  const result = run("B", TASK, [["catch --help; catch search -h; catch search query", ""]], answer(false));
  assert.equal(result.tools, 1);
  assert.equal(result.catch_calls, 3);
  assert.equal(result.help_calls, 2);
});

test("a compound shell failure is not an exit code from Catch", () => {
  for (const cmd of ["catch --help; rg foo", "zsh -lc 'catch messages x | rg foo'", "echo $(catch -h)"]) {
    for (const status of [1, 2]) {
      const result = run("B", TASK, [[cmd, "Exit code " + status]], answer(false));
      assert.equal(result.tool_errors, 1, cmd);
      assert.equal(result.catch_errors, 0, cmd);
    }
  }
  assert.equal(run("B", TASK, [["zsh -lc 'catch search x'", "Exit code 1"]], answer(false)).tool_errors, 0);
});

test("a session id attributed to another agent cannot satisfy a citation", () => {
  const wrong = run("B", TASK, [], answer(true, "s1", "s3").replace("agent-b", "agent-a"));
  assert.equal(wrong.backed, false);
  assert.equal(wrong.unknown_citations, 1);
});

test("a failed attempt to open a skill is not a successful read", () => {
  const cmd = "cat ~/.codex/skills/catch/SKILL.md";
  assert.equal(run("C2", TASK, [[cmd, "Exit code 1"]], answer(false)).skill, "attempted");
  assert.equal(run("C2", TASK, [[cmd, "Catch indexes local agent sessions"]], answer(false)).skill, "read");
  assert.equal(run("C2", TASK, [], answer(false)).skill, "unobserved");
});

test("the Skill body can be observed through a glob or relative read", () => {
  for (const cmd of ["cat ./skills/*/SKILL.md", "cd skills/catch && cat SKILL.md"]) {
    assert.equal(run("C1", TASK, [[cmd, "Catch indexes local agent sessions"]], answer(false)).skill, "read");
  }
  assert.equal(run("C2", TASK, [["ls", "SKILL.md"]], answer(false)).skill, "unobserved");
});

test("provisional shell estimates stay visible but never enter CLI aggregates", () => {
  const flagged = [
    "if test -f missing; then false; fi; catch search q",
    "set -e; test -d index && catch search needle",
    "set -e; if false; then catch search needle; fi",
    "set -e; { false && :; }; catch search needle",
    "set -e; set -- needle < missing.md; catch search needle",
    "bash -c 'test -d index || catch search needle'",
    "! catch search",
    "exit 0; catch search q",
    "exec catch -h; catch search q",
  ].map((cmd) => run("B", TASK, [[cmd, ""]], answer(false)));
  flagged.push(run("B", TASK, [["catch -h; catch search", "Exit code 2"]], answer(false)));
  const direct: [string, string][] = [
    ["catch -h", ""],
    ["catch search", "Exit code 2"],
  ];
  const known = run("B", TASK, direct, answer(false));
  const metadata = { set: "s", date: "d", agent: "a", model: "m", commit: "c", budget: null };
  const header = {
    ...metadata,
    groups: ["B"] as Group[],
    repeat: flagged.length + 1,
    seconds: 1,
    visible: 4,
  };
  const md = report([...flagged, known], [TASK], header, false);
  assert(md.includes(`| Runs included in CLI statistics | 1/${flagged.length + 1} |`), md);
  assert(md.includes("| `catch` calls, mean | 2.0 |"));
  assert(md.includes("| Other failed tool calls | 0 |"));
  assert(md.includes("| `catch` errors (excluding exit 1) | 1 |"));
  assert(md.includes("check unparsed shell command"));
});
