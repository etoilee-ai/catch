import type { Task } from "./agent-score.ts";
// Compare an ordinary file tree to the CLI without injecting evaluator identifiers into documents.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { root, sync, type Snapshot } from "./snapshot.ts";
import { libraryScope, visibleSessions } from "./markdown.ts";

type Row = { agent: string; session_id: string; path: string };
export type Documents = Map<string, { agent: string; session_id: string; lines: string[] }>;
const id = (row: Pick<Row, "agent" | "session_id">) => row.agent + "/" + row.session_id;

export function publish(out: string) {
  execFileSync(
    "cargo",
    [
      "test",
      "-q",
      "-p",
      "catch-engine",
      "--lib",
      "markdown_library::retrieval::publish_snapshot",
      "--",
      "--ignored",
      "--exact",
    ],
    { cwd: root, env: { ...process.env, CATCH_RETRIEVAL_TRIAL: out }, stdio: "inherit" },
  );
  const manifest = JSON.parse(readFileSync(join(out, "published.json"), "utf8")) as {
    root: string;
    documents: Row[];
  };
  assert.equal(dirname(manifest.root), join(out, "data"));
  const scope = new Map(libraryScope(join(out, "data")).map((row) => [id(row), row]));
  const selected: Row[] = [];
  const omitted = [];
  const library = join(out, "library");
  mkdirSync(library);
  for (const row of manifest.documents) {
    const state = scope.get(id(row));
    assert(state && scope.delete(id(row)), "Unexpected or duplicate document");
    if (state.hidden || state.archived) {
      omitted.push({ ...row, hidden: Boolean(state.hidden), archived: Boolean(state.archived) });
      continue;
    }
    const target = resolve(library, row.path);
    assert.equal(relative(library, target), row.path);
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(join(manifest.root, row.path), target);
    selected.push(row);
  }
  assert.equal(scope.size, 0, "Desktop library is missing conversations");
  assert(selected.length > 0);
  writeFileSync(join(out, "scope.json"), JSON.stringify({ selected, omitted }, null, 2));
  console.error(
    "Published",
    manifest.documents.length,
    "aligned",
    selected.length,
    "omitted",
    omitted.length,
  );
}

export function readDocuments(out: string): Documents {
  const { selected } = JSON.parse(readFileSync(join(out, "scope.json"), "utf8")) as { selected: Row[] };
  const library = join(out, "library");
  const docs: Documents = new Map();
  for (const row of selected) {
    const file = resolve(library, row.path);
    assert.equal(relative(library, file), row.path);
    const lines = readFileSync(file, "utf8").split("\n");
    if (lines.at(-1) === "") lines.pop();
    assert.equal(lines[0], "<!-- catch:conversation:2 -->");
    const path = row.path.normalize("NFC");
    assert(!docs.has(path));
    docs.set(path, { agent: row.agent, session_id: row.session_id, lines });
  }
  return docs;
}

// Prefixes of the same deterministic background corpus keep the questions and gold unchanged.
export function expand(snapshot: Snapshot, binary: string, total: number) {
  const initial = visibleSessions(snapshot.data).length;
  assert(initial <= total, "Scale cannot remove existing conversations");
  const topics = [
    "nginx",
    "Markdown",
    "streaming",
    "window",
    "配置",
    "登录",
    "截图",
    "索引",
    "项目",
    "timeout",
    "sync",
    "release",
  ];
  for (let i = 0; i < total - initial; i++) {
    const name = "bench-" + Math.floor(i / 25);
    const dir = join(snapshot.home, ".claude/projects", name);
    const cwd = join(snapshot.home, name);
    if (i % 25 === 0) {
      mkdirSync(join(cwd, ".git"), { recursive: true });
      mkdirSync(dir, { recursive: true });
    }
    const sessionId = "f0042700-0000-4000-8000-" + String(i).padStart(12, "0");
    const item = {
      type: "user",
      cwd,
      sessionId,
      uuid: sessionId,
      parentUuid: null,
      isSidechain: false,
      timestamp: new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString(),
      message: {
        role: "user",
        content:
          "Review " + topics[i % topics.length] + " in sample " + i + " for the next maintenance report.",
      },
    };
    writeFileSync(join(dir, sessionId + ".jsonl"), JSON.stringify(item) + "\n", { flag: "wx" });
  }
  sync(snapshot, binary);
  assert.equal(visibleSessions(snapshot.data).length, total, "Unexpected scaled session count");
}

// This checks the input, independently of any retrieval or model response.
export function locateEvidence(docs: Documents, tasks: Task[]) {
  const bySession = new Map([...docs].map(([path, doc]) => [id(doc), { path, lines: doc.lines }]));
  return tasks.flatMap((task) =>
    task.evidence.map((alternatives, index) => {
      const locations = alternatives.flatMap((source) => {
        const doc = bySession.get(source.agent + "/" + source.session);
        if (!doc || source.in === "tool_output") return [];
        const quote = source.quote.toLowerCase();
        const line = doc.lines.findIndex((text) => text.toLowerCase().includes(quote));
        return line === -1 ? [] : [{ path: doc.path, line: line + 1 }];
      });
      return { task: task.id, fact: index + 1, locations };
    }),
  );
}
