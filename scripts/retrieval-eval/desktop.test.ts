import { locateEvidence } from "./desktop.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { resultPaths } from "./desktop-results.ts";
import { auditTool } from "./shell-audit.ts";
import { prompt } from "./agent-prompt.ts";
import { score, type Task } from "./agent-score.ts";

const task: Task = {
  id: "sample",
  kind: "exact",
  question: "What?",
  language: "en",
  answer: "fact",
  evidence: [[{ agent: "agent", session: "id", quote: "fact" }]],
};
const file = "project/name.md";
const documents = new Map([[file, { agent: "agent", session_id: "id", lines: ["heading", "fact"] }]]);
function grade(path: string, line: number, evidence = task.evidence) {
  const result =
    "```json\n" +
    JSON.stringify({ found: true, answer: "answer", conversations: [{ path, line }] }) +
    "\n```";
  return score([{ type: "result", result }], {
    group: "D",
    task: { ...task, evidence },
    repeat: 1,
    sessions: new Set(["agent/id"]),
    boundaries: [],
    written: [],
    stopped: null,
    documents,
  });
}
test("desktop references resolve through the private manifest, never through agent-provided ids", () => {
  assert.equal(grade(file, 2).backed, true);
  assert.equal(grade("./library/" + file, 2).final?.conversations[0].session_id, "id");
  for (const [path, line] of [
    [file, 0],
    [file, 3],
    [file, 1.5],
    ["../" + file, 2],
    ["missing.md", 2],
  ] as const)
    assert.equal(grade(path, line).backed, false);
  assert.match(grade(file, 1).review.join(" "), /line/);
});
test("desktop references use path and line while the historical experiment keeps session ids", () => {
  assert.match(prompt("D", task, true, true), /"path"/);
  assert.doesNotMatch(prompt("D", task, true, true), /session_id/);
  assert.match(prompt("D", task, true), /session_id/);
});

test("source checks keep alternative locations private and skip stripped tool output", () => {
  const evidence = locateEvidence(documents, [
    {
      ...task,
      evidence: [
        [{ agent: "agent", session: "other", quote: "fact" }, ...task.evidence[0]],
        [{ ...task.evidence[0][0], in: "tool_output" }],
      ],
    },
  ]);
  assert.deepEqual(
    evidence.map((e) => e.locations),
    [[{ path: file, line: 2 }], []],
  );
});

test("a code fence in a desktop filename is part of the JSON citation", () => {
  const name = "project/sample ```sh example.md";
  documents.set(name, documents.get(file)!);
  try {
    assert.equal(grade(name, 2).backed, true);
  } finally {
    documents.delete(name);
  }
});

test("each credited group needs its own support even within the same session", () => {
  const evidence = [...task.evidence, [{ ...task.evidence[0][0], quote: "heading" }]];
  const run = grade(file, 2, evidence);
  assert.equal(run.cited_groups, 2);
  assert.deepEqual(run.review, ["verify cited line for evidence group 2"]);
  assert.equal(
    grade(file, 2, [...task.evidence, [{ ...task.evidence[0][0], quote: "other" }, ...task.evidence[0]]])
      .review.length,
    0,
  );
});

test("missed evidence separates file arguments with escapes or cd from search output", () => {
  const path = "Project - abc/Topic one.md";
  function missed(
    command: string,
    content = "fact",
    read = false,
    glob?: string,
    is_error = false,
    manifest = [path],
  ) {
    const run = score(
      [
        {
          type: "assistant",
          message: {
            content: [
              {
                type: "tool_use",
                id: "a",
                name: glob !== undefined ? "Glob" : read ? "Read" : "Bash",
                input:
                  glob !== undefined
                    ? { pattern: command, path: glob }
                    : read
                      ? { file_path: command }
                      : { command },
              },
            ],
          },
        },
        {
          type: "user",
          message: { content: [{ type: "tool_result", tool_use_id: "a", content, is_error }] },
        },
      ],
      {
        group: "D",
        task,
        repeat: 1,
        sessions: new Set(["agent/id"]),
        boundaries: [],
        written: [],
        stopped: null,
        work: "/trial/work",
        documents: new Map(
          manifest.map((key, i) => [
            key,
            i === 0 ? documents.get(file)! : { ...documents.get(file)!, session_id: "other" },
          ]),
        ),
      },
    );
    return run.missed;
  }
  assert.deepEqual(missed("cat library/Project\\ -\\ abc/Topic\\ one.md"), ["opened"]);
  assert.deepEqual(missed("cd 'library/Project - abc' && cat 'Topic one.md'"), ["opened"]);
  assert.deepEqual(missed("cd library/else && cat 'Topic one.md'"), ["not_seen"]);
  for (const cmd of [
    "cat 'other/" + path + "'",
    "cat 'library/" + path + ".bak'",
    "cat > 'library/" + path + "'",
    "cat 'id'",
  ])
    assert.deepEqual(missed(cmd), ["not_seen"], cmd);
  assert.deepEqual(missed("/trial/work/library/" + path, "fact", true), ["opened"]);
  assert.deepEqual(missed("cat '/trial/work/library/" + path + "'"), ["opened"]);
  assert.deepEqual(missed("/other/library/" + path, "fact", true), ["not_seen"]);
  for (const prefix of ["library/", "./library/", "/trial/work/library/", ""]) {
    for (const suffix of ["", ":17:fact", ":fact", "-17-fact"])
      assert.deepEqual(
        missed(suffix ? "rg -n -C1 fact library" : "rg -l fact library", prefix + path + suffix),
        ["seen"],
        prefix + path + suffix,
      );
  }
  for (const output of [
    "library/" + path + ".bak",
    "other/" + path,
    "cat: library/" + path + ".bak: No such file",
    "other/library/" + path,
  ])
    assert.deepEqual(missed("rg -l fact library", output), ["not_seen"], output);
  const json = (text: string) => JSON.stringify({ type: "match", data: { path: { text } } });
  assert.deepEqual(missed("rg --json fact library", json("library/" + path)), ["seen"]);
  assert.deepEqual(missed("rg --json fact library", json("library/" + path + ".bak")), ["not_seen"]);
  assert.deepEqual(missed("rg --json fact library", json("other/" + path)), ["not_seen"]);
  for (const output of ["Topic one.md", "./Topic one.md:3:fact", "../" + path, json("Topic one.md")]) {
    assert.deepEqual(
      missed(
        "cd 'library/Project - abc' && " +
          (output.startsWith("{")
            ? "rg --json fact .."
            : output.includes(":")
              ? "rg -n fact .."
              : "rg -l fact .."),
        output,
      ),
      ["seen"],
      output,
    );
    assert.deepEqual(missed("cd 'library/else' && find .", "Topic one.md"), ["not_seen"]);
  }
  const result = "library/" + path;
  assert.deepEqual(
    missed(
      "find library missing -name '*.md'",
      result + "\nfind: missing: No such file",
      false,
      undefined,
      true,
    ),
    ["seen"],
  );
  assert.deepEqual(missed("rg -l fact library; cd library && pwd", result), ["seen"]);
  const longer = "Project - abc/Topic one.md-2-notes.md";
  assert.deepEqual(missed("find library", "library/" + longer, false, undefined, false, [path, longer]), [
    "not_seen",
  ]);
  assert.deepEqual(missed("find library", "library/" + longer, false, undefined, false, [longer]), ["seen"]);
  assert.deepEqual(missed("cd 'library/Project - abc' && find .. -name 'Topic one.md'", "../" + path), [
    "seen",
  ]);
  assert.deepEqual(missed(result, result, false, ""), ["opened"]);
  assert.deepEqual(missed(path, result, false, "/trial/work/library"), ["opened"]);
  assert.deepEqual(missed("*.md", result, false, "library/Project - abc"), ["seen"]);
  assert.deepEqual(missed(path, "", false, "other"), ["not_seen"]);
});

test("subshells and pipelines cannot move a later read into a different project", () => {
  for (const nested of [
    "(cd ../project && ls)",
    "echo $(cd ../project)",
    "cd ../project | cat",
    "cd ../project &",
  ]) {
    const audit = auditTool("cd library/other; " + nested + "\ncat topic.md");
    assert.deepEqual([...audit.paths], ["library/other/topic.md"], nested);
  }
});
test("an unknown directory leaves relative filenames for manual review", () => {
  const audit = auditTool('cd library/project && cd "$subdir" && cat topic.md');
  assert.equal(audit.incomplete, true);
  assert.equal(audit.paths.size, 0);
});
test("input redirects resolve in the command directory, excluding output and inline data", () => {
  const audit = auditTool(
    "cd library/project && cat < 'Topic one.md' > copy.md; cat <<< data.md; cat <<END.md\nEND.md",
  );
  assert.deepEqual([...audit.paths], ["library/project/Topic one.md"]);
});

test("grep context and literal listings with the same text identify different paths", () => {
  const base = "Project/Topic.md";
  const longer = base + "-12-notes.md";
  const docs = new Map([
    [base, documents.get(file)!],
    [longer, documents.get(file)!],
  ]);
  const matches = (cmd: string, line = "library/" + longer) => [
    ...resultPaths(line, "/work", auditTool(cmd).outputDirs, false, docs),
  ];
  assert.deepEqual(matches("rg -n -H --no-heading -A 1 needle library"), ["library/" + base]);
  assert.deepEqual(matches("find library"), ["library/" + longer]);
  assert.deepEqual(matches("find library; rg -n -A1 needle library"), []);
  assert.deepEqual(matches("ls -1 library/Other && cd library/Project && pwd", "Topic.md"), []);
  const multi = "(cd library/Project && rg -l fact .); (cd library/Other && rg -l fact .)";
  assert.deepEqual(matches(multi, "Topic.md"), ["library/" + base]);
  docs.set("Other/Topic.md", documents.get(file)!);
  assert.deepEqual(matches(multi, "Topic.md"), []);
  for (const flag of ["-L -n needle", "-ehello"])
    assert.deepEqual(matches("rg " + flag + " library", "library/" + base + ":17:needle"), [
      "library/" + base,
    ]);
  assert.deepEqual(
    matches(
      "rg -n -H --no-heading -B1 needle library | head -n 1",
      "library/" + base + "-12-See README.md:4",
    ),
    ["library/" + base],
  );
  assert.deepEqual(matches("ls -1 -I '*.tmp' -- library/Project", "Topic.md"), ["library/" + base]);
  assert.deepEqual(matches("ls -1 -I '*.tmp' library/Project/Topic.md", "library/" + base), [
    "library/" + base,
  ]);
});

test("indexed text resolves collisions between numbered matches and context", () => {
  const lines = Array<string>(17).fill("");
  lines[11] = "notes.md";
  const docs = new Map([
    ["Project/Topic.md", { ...documents.get(file)!, lines }],
    ["Project/Topic.md-12-notes.md", { ...documents.get(file)!, lines: [...lines.slice(0, 16), "needle"] }],
  ]);
  const output = (cmd: string, line: string) => [
    ...resultPaths(line, "/work", auditTool(cmd).outputDirs, false, docs),
  ];
  const context = "rg -n -H --no-heading -A1 needle library | head -n 1";
  const prefix = "library/Project/Topic.md";
  assert.deepEqual(output(context, prefix + "-12-notes.md:17:needle"), [prefix + "-12-notes.md"]);
  assert.deepEqual(
    output(context.replace("rg ", "rg -g '*.md' --hidden "), prefix + "-12-notes.md:17:needle"),
    [prefix + "-12-notes.md"],
  );
  lines[11] = "notes.md:17:needle";
  assert.deepEqual(output(context, prefix + "-12-notes.md:17:needle"), []);
  assert.deepEqual(
    output(
      "(cd library/Other; grep -xF 'Topic.md' Notes.md); (cd library/Project; rg -l absent .)",
      "Topic.md",
    ),
    [],
  );
  assert.deepEqual(output("rg -Elatin1 -n needle library", prefix + ":17:needle"), [prefix]);
});

test("search headings and NUL fields identify paths without crediting match text", () => {
  const docs = new Map([
    ["A/Topic.md", { ...documents.get(file)!, lines: ["the needle"] }],
    ["B/Topic.md", { ...documents.get(file)!, lines: ["needle"] }],
  ]);
  const matches = (cmd: string, line: string) => [
    ...resultPaths(line, "/work", auditTool(cmd).outputDirs, false, docs),
  ];
  const a = "library/A/Topic.md",
    b = "library/B/Topic.md";
  assert.deepEqual(matches("rg --heading -n needle library", a + "\n17:needle\n" + b), [a]);
  assert.deepEqual(matches("rg --heading needle library", a + "\n" + b + "\n\n" + b + "\nneedle"), [a, b]);
  for (const flag of ["rg --null", "rg -0", "grep -Z"])
    assert.deepEqual(matches(flag + " -n needle library", a + "\0" + b + "\n"), [a]);
  assert.deepEqual(
    matches("(cd library/A; rg -nHo needle .); (cd library/B; rg -nHo absent .)", "Topic.md:1:needle"),
    [],
  );
});

test("unframed text never acts as a heading or a line number", () => {
  const docs = new Map([
    ["A/Topic.md", { ...documents.get(file)!, lines: ["1:needle"] }],
    ["B/Topic.md", { ...documents.get(file)!, lines: ["needle"] }],
  ]);
  const matches = (cmd: string, line: string) => [
    ...resultPaths(line, "/work", auditTool(cmd).outputDirs, false, docs),
  ];
  assert.deepEqual(
    matches("rg --heading --no-line-number -F test library/A/Topic.md", "library/B/Topic.md"),
    [],
  );
  assert.deepEqual(
    matches("rg -H --heading -C2 needle library", "library/A/Topic.md\nneedle\n\nlibrary/B/Topic.md"),
    [],
  );
  assert.deepEqual(
    matches("(cd library/A; rg -H needle .); (cd library/B; rg -H absent .)", "Topic.md:1:needle"),
    [],
  );
});

test("search records cannot identify a document outside the selected inputs", () => {
  const a = "library/A/Topic.md",
    b = "library/B/Topic.md";
  const docs = new Map([
    ["A/Topic.md", { ...documents.get(file)!, lines: ["", b, "needle"] }],
    ["B/Topic.md", { ...documents.get(file)!, lines: ["needle"] }],
  ]);
  const matches = (cmd: string, line: string) => [
    ...resultPaths(line, "/work", auditTool(cmd).outputDirs, false, docs),
  ];
  assert.deepEqual(matches("rg --heading -H '^' " + a, a + "\n\n" + b + "\nneedle"), [a]);
  assert.deepEqual(matches("rg --heading -H '^' library", a + "\n\n" + b + "\nneedle"), [a]);
  assert.deepEqual(matches("rg --heading needle library/A", a + "\nneedle"), [a]);
  assert.deepEqual(matches("rg --heading needle " + a + " " + b, b + "\nneedle"), [b]);
  assert.deepEqual(matches("rg -F needle " + a, b + ":needle"), []);
  assert.deepEqual(matches("rg -HF needle " + a, a + ":needle"), [a]);
});

test("search targets distinguish shell globs from quoted filenames", () => {
  const a = "library/A/Topic.md";
  const docs = new Map([["A/Topic.md", documents.get(file)!]]);
  const matches = (cmd: string) => [...resultPaths(a, "/work", auditTool(cmd).outputDirs, false, docs)];
  assert.deepEqual(matches("rg -l needle library/*/*.md"), [a]);
  assert.deepEqual(matches("rg -l needle library/*"), [a]);
  assert.deepEqual(matches("rg -l needle library/B/*.md"), []);
  assert.deepEqual(matches("rg -l needle library/B library/A/*.md"), [a]);
  assert.deepEqual(matches("rg -l needle 'library/*/*.md'"), []);
  assert.deepEqual(matches("rg -l needle library/\\*/\\*.md"), []);
  assert.deepEqual(matches('rg -l needle library/B "$input"'), [a]);
});

test("rg file listings have no pattern operand and do not open the listed documents", () => {
  const a = "library/A/Topic.md",
    b = "library/B/Topic.md";
  const docs = new Map([
    ["A/Topic.md", documents.get(file)!],
    ["B/Topic.md", documents.get(file)!],
  ]);
  const audit = auditTool("rg --files -g '*.md' -- library/A " + b);
  assert.deepEqual([...resultPaths(a + "\n" + b, "/work", audit.outputDirs, false, docs)], [a, b]);
  assert.equal(audit.paths.size, 0);
});

test("search modes separate filenames from body text and read each NUL record", () => {
  const a = "library/A/a.md",
    b = "library/B/b.md";
  const docs = new Map([
    ["A/a.md", { agent: "a", session_id: "1", lines: ["needle", b] }],
    ["B/b.md", { agent: "b", session_id: "2", lines: ["needle"] }],
    ["{A,B}/a.md", { agent: "a", session_id: "4", lines: ["needle"] }],
    ["[draft]/a.md", { agent: "a", session_id: "3", lines: ["needle"] }],
  ]);
  const hits = (cmd: string, output: string) => [
    ...resultPaths(output, "/work", auditTool(cmd).outputDirs, false, docs),
  ];
  const native = (outputMode: string, output: string) => {
    const source = { command: "Grep", dir: "/work", args: [], outputMode };
    return [...resultPaths(output, "/work", [source], true, docs)];
  };
  assert.deepEqual(native("content", a), []);
  assert.deepEqual(native("files_with_matches", a), [a]);
  assert.deepEqual(native("content", a + ":1:needle"), [a]);
  assert.deepEqual(hits("rg -Il needle library", a), [a]);
  assert.deepEqual(hits("grep -hlZ needle library/*/*.md", a + "\0" + b + "\0"), [a, b]);
  assert.deepEqual(hits("rg -l needle 'library/{A,B}'/*.md", "library/{A,B}/a.md"), ["library/{A,B}/a.md"]);
  assert.deepEqual(hits("rg -l needle 'library/[draft]'/*.md", "library/[draft]/a.md"), [
    "library/[draft]/a.md",
  ]);
  assert.deepEqual(hits("rg --heading needle library", a + "\nneedle\n\n" + b + "\nneedle"), [a, b]);
  assert.deepEqual(hits("rg --heading -r fake needle library", a + "\n\n" + b + "\nneedle"), [a]);
  assert.deepEqual(hits("rg needle library/A/*.md", a + ":needle"), []);
  assert.deepEqual(hits("rg -H needle library/A/*.md", a + ":needle"), [a]);
});

test("unnumbered headings account for skipped lines and replacement text", () => {
  const a = "library/A/a.md",
    b = "library/B/b.md";
  const docs = new Map([
    ["A/a.md", { agent: "a", session_id: "1", lines: ["", "unrelated", b, "needle"] }],
    ["B/b.md", { agent: "b", session_id: "2", lines: ["needle"] }],
  ]);
  const hits = (cmd: string, output: string) => [
    ...resultPaths(output, "/work", auditTool(cmd).outputDirs, false, docs),
  ];
  assert.deepEqual(hits("rg --heading -g '!b.md' '^$|b.md|needle' library", a + "\n\n" + b + "\nneedle"), [
    a,
  ]);
  assert.deepEqual(hits("rg --heading -r fake needle library", a + "\nfake\n\n" + b + "\nfake"), [a, b]);
  assert.deepEqual(hits("rg --heading needle library; rg --heading 'fact|answer' library", a + "\nneedle"), [
    a,
  ]);
  const batch = "rg --heading needle library; rg --heading 'fact|answer' library";
  docs.get("B/b.md")!.lines.push("answer");
  docs.get("A/a.md")!.lines = ["needle"];
  assert.deepEqual(hits(batch, a + "\nneedle\n" + b + "\nanswer"), [a, b]);
  docs.get("A/a.md")!.lines = ["needle", b, "answer"];
  assert.deepEqual(hits(batch, a + "\nneedle\n" + b + "\nanswer"), [a]);
  docs.get("A/a.md")!.lines = ["", "unrelated", "  " + b, "needle"];
  assert.deepEqual(
    hits("rg --heading --trim '^$|library/B/b.md|needle' library", a + "\n\n" + b + "\nneedle"),
    [a],
  );
  docs.get("A/a.md")!.lines.unshift("needle");
  assert.deepEqual(hits("rg --heading -r fake --passthru needle library", a + "\nfake\n\n" + b + "\nfake"), [
    a,
  ]);
  assert.deepEqual(hits("rg --heading needle library", a + "\nneedle\n\n" + b + "\nneedle"), [a, b]);
  assert.deepEqual(hits("grep -Z -n needle library/*/*.md", a + "\x004:needle\n" + b + "\x001:needle\n"), [
    a,
    b,
  ]);
});
