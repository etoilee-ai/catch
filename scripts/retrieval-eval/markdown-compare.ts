// Run the pilot queries against the same isolated snapshot and its Markdown reading directory.
import assert from "node:assert/strict";
import { readDocuments } from "./desktop.ts";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { buildCatch, fixtures, root, takeSnapshot, type HomeCopy } from "./snapshot.ts";
import { readCli, writeLibrary } from "./markdown.ts";
import type { Task } from "./agent-score.ts";

type Key = { agent: string; session_id: string };
type QueryTask = Task & { queries: string[] };

const set = JSON.parse(readFileSync(join(fixtures, "pilot.json"), "utf8")) as {
  home: HomeCopy[];
  tasks: QueryTask[];
};
const [mode, run] = process.argv.slice(2);
const desktop = mode === "--desktop";
assert(
  !mode || (desktop && run && /^offline-[a-zA-Z0-9]{6}$/.test(run)),
  "Expected --desktop offline-XXXXXX",
);
const source = desktop ? join(root, "target/agent-eval/pilot", run) : null;
const binary = buildCatch();
const snapshot = source
  ? { home: join(source, "home"), data: join(source, "data") }
  : takeSnapshot("pilot", set, binary);
const parent = join(root, "target/markdown-eval");
mkdirSync(parent, { recursive: true });
const out = mkdtempSync(join(parent, "pilot-"));
const library = join(source ?? out, "library");
const files: Map<string, Key> = source
  ? new Map([...readDocuments(source)].map(([path, { agent, session_id }]) => [path, { agent, session_id }]))
  : writeLibrary(snapshot, binary, library);

// One ordinary file search per query. Count literal occurrences of any whitespace-separated term;
// rank by count and break ties by filename. Exclude the generated contents page to avoid duplicates.
function searchFiles(query: string): Key[] {
  const patterns = query
    .trim()
    .split(/\s+/)
    .flatMap((term) => ["-e", term]);
  const result = spawnSync(
    "rg",
    [
      "--no-config",
      "--no-ignore",
      "-i",
      "-F",
      "--count-matches",
      "--with-filename",
      "-g",
      desktop ? "*.md" : "conversation-*.md",
      ...patterns,
      ".",
    ],
    { cwd: library, encoding: "utf8", maxBuffer: 128 * 1024 * 1024 },
  );
  if (result.error) throw result.error;
  if (result.status !== 0 && result.status !== 1) throw new Error(result.stderr);
  return result.stdout
    .trim()
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => {
      const match = /^(?:\.[\\/])?(.+\.md):(\d+)$/.exec(line.normalize("NFC"));
      if (!match || !files.has(match[1])) throw new Error("Unexpected rg output: " + line);
      return { file: match[1], count: Number(match[2]) };
    })
    .sort((a, b) => b.count - a.count || a.file.localeCompare(b.file))
    .map((hit) => files.get(hit.file)!);
}

function runQuery(task: QueryTask, search: () => Key[]) {
  const start = performance.now();
  const hits = search().slice(0, 10);
  const ms = performance.now() - start;
  const ranks = task.evidence.map(
    (group) =>
      hits.findIndex((hit) =>
        group.some((e) => e.in !== "tool_output" && e.agent === hit.agent && e.session === hit.session_id),
      ) + 1,
  );
  return { hits, ms, ranks };
}

type Measurement = ReturnType<typeof runQuery>;
function summary(rows: Measurement[]) {
  const answerable = rows.filter((row) => row.ranks.length);
  const mean = (values: number[]) => Number((values.reduce((a, b) => a + b, 0) / values.length).toFixed(3));
  return {
    scored: answerable.length,
    recall_at_10: mean(answerable.map(({ ranks }) => ranks.filter(Boolean).length / ranks.length)),
    mrr_at_10: mean(
      answerable.map(({ ranks }) => Math.max(0, ...ranks.filter(Boolean).map((rank) => 1 / rank))),
    ),
    no_answer_with_hits: rows.filter((row) => !row.ranks.length && row.hits.length).length,
    no_answer_queries: rows.length - answerable.length,
    mean_ms: mean(rows.map((row) => row.ms)),
  };
}

const queries = set.tasks.flatMap((task) =>
  task.queries.map((query) => ({
    task: task.id,
    query,
    cli: runQuery(task, () =>
      readCli<{ hits: Key[] }>(snapshot, binary, ["search", query]).hits.map(({ agent, session_id }) => ({
        agent,
        session_id,
      })),
    ),
    markdown: runQuery(task, () => searchFiles(query)),
  })),
);
const results = {
  tasks: set.tasks.length,
  conversations: files.size,
  queries: queries.length,
  cli: summary(queries.map((row) => row.cli)),
  markdown: summary(queries.map((row) => row.markdown)),
};
// Catch's committed pilot scores guard the units, denominators and handling of removed evidence.
const expected = JSON.parse(readFileSync(join(fixtures, "pilot-results.json"), "utf8")).summary[0];
if (
  !desktop &&
  (results.cli.scored !== expected.queries ||
    results.cli.recall_at_10 !== expected.recall_at_10 ||
    results.cli.mrr_at_10 !== expected.mrr_at_10)
)
  throw new Error("CLI scores differ from the retrieval pilot baseline; check the snapshot and scoring");
writeFileSync(join(out, "results.json"), JSON.stringify({ source, results, queries }, null, 2) + "\n");
console.error(out, results);
