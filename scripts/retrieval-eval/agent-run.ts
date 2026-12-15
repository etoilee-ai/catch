// Offline unless a single client and --run-paid are explicitly selected.
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
  copyFileSync,
  existsSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { planOptions, type Agent } from "./protocol.ts";
import { clientCommand, prepare, launch, execute, skillTemplate } from "./trial.ts";
import { buildCatch, prepareHome, sync, fixtures, root, type HomeCopy } from "./snapshot.ts";
import { visibleSessions } from "./markdown.ts";
import { publish, readDocuments, expand, locateEvidence } from "./desktop.ts";
import { prompt } from "./agent-prompt.ts";
import { report, blindAnswer } from "./agent-report.ts";
import { boundaries, score, type Event, type Group, type Run, type Task } from "./agent-score.ts";
import { frozenTasks, digest, verifyHome } from "./quality60.ts";
import { executable, attempt, checkSetup, fingerprints } from "./codex-attempts.ts";
import { codexEvents } from "./codex-review.ts";

const options = planOptions(process.argv.slice(2));
const { name, groups, repeat, paid, seconds, resume } = options;
if (name !== "quality60" && !existsSync(join(fixtures, name + ".json")))
  throw new Error(`Missing local ${name}.json. See fixtures/retrieval-eval/README.md`);
const set: { home: HomeCopy[]; tasks: Task[] } =
  name === "quality60"
    ? { home: [{ from: "../../target/retrieval-eval/quality60/home", to: "." }], tasks: frozenTasks() }
    : JSON.parse(readFileSync(join(fixtures, name + ".json"), "utf8"));
const tasks =
  options.tasks?.map((id) => {
    const task = set.tasks.find((t) => t.id === id);
    assert(task, "Unknown task " + id);
    return task;
  }) ?? set.tasks;
const plan = tasks.flatMap((task) =>
  Array.from({ length: repeat }, (_, i) =>
    groups.map((_group, j) => {
      const group = groups[(i + j + tasks.indexOf(task)) % groups.length];
      return {
        task,
        group,
        n: i + 1,
        text: prompt(group, task, true, group === "D"),
        label: task.id + "-" + group + "-" + (i + 1),
      };
    }),
  ).flat(),
);
const parent = join(root, "target/agent-eval", name);
mkdirSync(parent, { recursive: true });
const out = resume ? join(parent, resume) : mkdtempSync(join(parent, paid ? "run-" : "offline-"));
console.error(out);
const snapshot = { data: join(out, "data"), home: join(out, "home") };
const binary = join(out, "catch");
const library = join(out, "library");
if (!resume) {
  copyFileSync(buildCatch(), binary);
  prepareHome(snapshot, set.home);
  if (name === "quality60") verifyHome(snapshot.home);
  sync(snapshot, binary);
  mkdirSync(join(out, "events"));
  if (options.scale) expand(snapshot, binary, options.scale);
  if (groups.includes("D")) publish(out);
  else mkdirSync(library);
  renameSync(snapshot.home, join(out, "offline"));
}
const DATABASES = ["index.db", "archive.db"];
const which = (tool: string) => execFileSync("which", [tool], { encoding: "utf8" }).trim();
const inputs = {
  library,
  data: snapshot.data,
  schema: groups.includes("A") ? schemaDoc(snapshot.data) : "",
  binary: executable(binary),
  rg: executable(which("rg")),
  skill: skillTemplate(),
};
const documents = groups.includes("D") ? readDocuments(out) : undefined;
const sessions = storedSessions(snapshot.data);
const visible = new Set(visibleSessions(snapshot.data).map((s) => s.agent + "/" + s.session_id));
if (documents && !resume) {
  const evidence = locateEvidence(documents, tasks);
  const found = evidence.filter((e) => e.locations.length > 0).length;
  writeFileSync(join(out, "evidence.json"), JSON.stringify(evidence, null, 2));
  console.error(found, "of", evidence.length, "annotated groups have a literal line in the library");
  if (name === "quality60")
    assert.equal(found, evidence.length, "Check the frozen quotes against the published files");
}
const before = fingerprints(snapshot.data, library);
const hash = (value: unknown) => digest(Buffer.from(JSON.stringify(value)));
const meta = {
  name,
  groups,
  repeat,
  seconds,
  jobs: options.jobs,
  scale: options.scale ?? null,
  scope: documents ? fileHash(join(out, "scope.json")) : null,
  inputs: before,
  skill: hash(inputs.skill),
  binary: inputs.binary.hash,
  rg: inputs.rg.hash,
  plan: hash(plan),
  commit: execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim(),
};
for (const agent of options.agents) await runClient(agent);
assert.deepEqual(fingerprints(snapshot.data, library), before, "Evaluation inputs changed");

async function runClient(agent: Agent) {
  const command = paid ? clientCommand(which(agent)) : null;
  const version = command
    ? execFileSync(command.program, [...command.prefix, "--version"], { encoding: "utf8" }).trim()
    : agent;
  const model = options.model ?? (agent === "claude" ? "claude-sonnet-5-5" : "gpt-6.2-sol");
  const budget = agent === "claude" ? options.budget : null;
  const header = {
    set: name,
    visible: visible.size,
    agent: version,
    model,
    commit: meta.commit,
    groups,
    repeat,
    budget,
    seconds,
    date: new Date().toISOString().slice(0, 10),
  };
  console.error(
    agent,
    model,
    plan.length,
    "planned trials,",
    seconds,
    "s each,",
    budget === null ? "no USD cap" : "up to $" + budget * plan.length,
  );
  if (!command) {
    for (const group of groups) await isolated(agent, group, async () => {});
    writeFileSync(
      join(out, agent + ".json"),
      JSON.stringify({ ...meta, model, budget, agent, paid, planned: plan.map((p) => p.label) }, null, 2),
    );
    console.error(agent, groups.join(","), "fixtures checked offline. No agent or model started.");
    return;
  }
  checkSetup(out, { ...meta, model, budget, agent, version }, Boolean(resume));
  const events = join(out, "events");
  const runs: Run[] = [];
  const failures: string[] = [];
  let next = 0;
  const worker = async () => {
    while (next < plan.length && !failures.length) {
      const item = plan[next++];
      const pending = attempt(events, item.label, (file) =>
        runs.push(JSON.parse(readFileSync(file, "utf8"))),
      );
      if (!pending) continue;
      try {
        await isolated(agent, item.group, async (setup) => {
          const originals = setup.guarded.map(fileHash);
          const invocation = launch(agent, setup, command, model, options.budget);
          const ms = await execute(command, setup, invocation, pending.file, item.text, seconds);
          const written = setup.guarded.filter((f, i) => fileHash(f) !== originals[i]);
          const trace = agent === "codex" ? codexEvents(pending.file, ms).trace : claudeEvents(pending.file);
          const run = score(trace, {
            task: item.task,
            work: setup.work,
            skillPath: setup.skillPath,
            group: item.group,
            repeat: item.n,
            sessions: item.group === "A" ? sessions : visible,
            documents: item.group === "D" ? documents : undefined,
            boundaries: boundaries(item.group, root),
            written,
            stopped: null,
          });
          run.duration_ms = ms;
          assert(!written.length, "Trial modified its databases");
          run.attempt = pending.number;
          pending.finish(run);
          runs.push(run);
        });
      } catch (error) {
        failures.push(item.label);
        console.error(error);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(options.jobs, plan.length) }, worker));
  assert(!failures.length, "Stopped on failed attempts: " + failures.join(", "));
  assert.deepEqual(fingerprints(snapshot.data, library), before);
  runs.sort((a, b) => a.task.localeCompare(b.task) || a.group.localeCompare(b.group) || a.repeat - b.repeat);
  writeFileSync(join(out, "runs.json"), JSON.stringify(runs, null, 2));
  blindReview(runs);
  writeFileSync(join(out, "report.md"), report(runs, tasks, header, true));
  writeFileSync(join(out, "summary.md"), report(runs, tasks, header, false));
}

async function isolated(
  agent: Agent,
  group: Group,
  run: (setup: ReturnType<typeof prepare>) => Promise<void>,
) {
  const trials = join(tmpdir(), "catch-agent-runs");
  mkdirSync(trials, { recursive: true, mode: 0o700 });
  const dir = realpathSync(mkdtempSync(join(trials, "trial-")));
  try {
    await run(prepare(dir, group, agent, inputs));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function fileHash(file: string) {
  return digest(readFileSync(file));
}

function claudeEvents(file: string) {
  const events = readFileSync(file, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as Event);
  const end = events
    .slice()
    .reverse()
    .find((e) => e.type === "result");
  assert(
    end?.usage && !end.is_error && end.subtype === "success",
    "Incomplete Claude trial. Check the local event stream.",
  );
  return events;
}

function storedSessions(data: string) {
  const db = new DatabaseSync(join(data, "index.db"), { readOnly: true });
  try {
    return new Set(
      db
        .prepare("SELECT agent,session_id FROM session")
        .all()
        .map((row) => row.agent + "/" + row.session_id),
    );
  } finally {
    db.close();
  }
}
/** What group A is told: what each database holds and its schema, as SQLite records it. */
function schemaDoc(data: string): string {
  const parts = [
    "# Catch's data",
    "",
    "Catch reads the session files of the user's coding agents and keeps what it read in SQLite databases,",
    "copied into `catch-data/` for you. Open them read only.",
    "",
    "- `index.db`: what Catch derived from the records: sessions, messages, tool calls, files written, titles.",
    "- `archive.db`: the records themselves, compressed in blocks, by session file.",
  ];
  for (const database of DATABASES) {
    const db = new DatabaseSync(join(data, database), { readOnly: true });
    const rows = db
      .prepare(
        "SELECT name, sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' " +
          "ORDER BY CASE type WHEN 'table' THEN 0 WHEN 'view' THEN 1 WHEN 'index' THEN 2 ELSE 3 END, name",
      )
      .all() as { name: string; sql: string }[];
    db.close();
    // A full-text table's own storage tables are SQLite's, not Catch's.
    const virtual = rows.filter((row) => /^CREATE VIRTUAL TABLE/i.test(row.sql)).map((row) => `${row.name}_`);
    const kept = rows.filter((row) => !virtual.some((prefix) => row.name.startsWith(prefix)));
    parts.push("", `## ${database}`, "", "```sql", kept.map((row) => `${row.sql};`).join("\n\n"), "```");
  }
  return `${parts.join("\n")}\n`;
}

// The reviewer sees the answer before the interface, usage or command trace.
function blindReview(runs: Run[]) {
  const sheet = join(out, "blind.json");
  if (existsSync(sheet)) return;
  const entries = runs.map((run) => ({ key: randomUUID(), run })).sort((a, b) => a.key.localeCompare(b.key));
  const rows = entries.map(({ key, run }) => {
    const task = tasks.find((t) => t.id === run.task)!;
    return {
      key,
      question: task.question,
      reference: task.answer,
      ...blindAnswer(run.final),
      complete: null,
      unsupported_claim: null,
      reason: null,
    };
  });
  writeFileSync(
    join(out, "review-key.json"),
    JSON.stringify(
      entries.map(({ key, run }) => ({ key, task: run.task, group: run.group, repeat: run.repeat })),
      null,
      2,
    ),
  );
  writeFileSync(sheet, JSON.stringify(rows, null, 2), { flag: "wx" });
}
