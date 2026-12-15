// Offline replay of archived sessions. All generated files, including the simulated native inputs, stay in target/.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { roundTrip } from "./archive-roundtrip.ts";
import { decode, readCli } from "./markdown.ts";
import { copyReplayInputs, sync, type Snapshot } from "./snapshot.ts";
import { experiment, frozenTasks, digest } from "./quality60.ts";

const set = process.argv[2] ?? "pilot";
assert(set === "pilot" || set === "quality60", "usage: recovery.ts [pilot|quality60]");
if (set === "quality60") frozenTasks();
const { dir, binary, snapshot, library, files } = experiment(set);
const db = (data: string) => new DatabaseSync(join(data, "index.db"), { readOnly: true });
function newProfile(name: string) {
  const data = join(dir, name);
  mkdirSync(data);
  return { home: name === "reading" ? join(dir, "reading-home") : snapshot.home, data };
}

function replay(name: "archive" | "full") {
  const restored = newProfile(name);
  copyReplayInputs(snapshot.data, restored.data, name);
  if (name === "full")
    console.error("Full format", roundTrip(snapshot.data, restored.data, join(dir, "full-library")));
  const log = sync(restored, binary);
  writeFileSync(join(dir, name + ".log"), log);
  assert.match(log, /read 0 of 0 session files/);
  const left = db(snapshot.data),
    right = db(restored.data);
  try {
    const counts: Record<string, number> = {};
    for (const table of ["session", "message", "tool_call", "file_write", "file_progress"]) {
      const rows = (index: DatabaseSync) =>
        index
          .prepare("SELECT * FROM " + table)
          .all()
          .map((row) => digest(Buffer.from(JSON.stringify(row))))
          .sort();
      const expected = rows(left);
      assert.deepEqual(rows(right), expected, table + " changed during replay");
      counts[table] = expected.length;
    }
    console.error(name, counts);
  } finally {
    left.close();
    right.close();
  }
}

type Conversation = ReturnType<typeof decode>;
// Only the fields represented by the reading copy count. A label never becomes a guessed cwd.
function simulate(home: string, { agent, id, messages }: Conversation) {
  const claude = agent === "claude-code";
  const date = messages[0].at;
  assert(date && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d/.test(date));
  const path = claude
    ? join(home, ".claude/projects/markdown-import", id + ".jsonl")
    : join(
        home,
        ".codex/sessions",
        date.slice(0, 10).replaceAll("-", "/"),
        "rollout-" + date.slice(0, 19).replaceAll(":", "-") + "-" + id + ".jsonl",
      );
  const records: object[] = claude ? [] : [{ type: "session_meta", timestamp: date, payload: { id } }];
  for (const { said, at: timestamp, text } of messages) {
    const user = said === "prompt";
    const role = user ? "user" : "assistant";
    if (claude)
      records.push({
        sessionId: id,
        type: role,
        timestamp,
        uuid: randomUUID(),
        message: { role, content: [{ type: "text", text }] },
      });
    else
      records.push({
        timestamp,
        type: user ? "event_msg" : "response_item",
        payload: user
          ? { type: "user_message", message: text }
          : { type: "message", role, content: [{ type: "output_text", text }] },
      });
  }
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, records.map((record) => JSON.stringify(record) + "\n").join(""));
}

function readMessages(profile: Snapshot, agent: string, id: string) {
  const result = readCli<{
    messages: Conversation["messages"];
    project: string | null;
    project_pending: boolean;
  }>(profile, binary, ["messages", agent, id]);
  return {
    messages: result.messages.map(({ message, said, at, text }) => ({ message, said, at, text })),
    project: result.project ?? (result.project_pending ? "(pending)" : "(unclassified)"),
  };
}

function readingCopy() {
  const imported = newProfile("reading");
  let count = 0,
    labels = 0;
  for (const [file, source] of files) {
    const conversation = decode(readFileSync(join(library, file), "utf8"));
    const { id, agent, project } = conversation;
    assert.equal(id, source.session_id);
    assert.equal(agent, source.agent);
    const original = readMessages({ ...snapshot, data: join(dir, "archive") }, agent, id);
    assert.equal(project, original.project);
    assert.deepEqual(conversation.messages, original.messages);
    count += original.messages.length;
    if (project !== "(pending)" && project !== "(unclassified)") labels++;
    if (set === "quality60") simulate(imported.home, conversation);
  }
  console.error("Reading copy", { sessions: files.size, messages: count, confirmedLabels: labels });
  if (set === "pilot") {
    assert.equal(labels, 6);
    return;
  }
  assert.equal(count, 4263);
  sync(imported, binary);
  renameSync(imported.home, join(dir, "import-offline"));
  for (const { agent, session_id: id } of files.values()) {
    assert.deepEqual(readMessages(imported, agent, id).messages, readMessages(snapshot, agent, id).messages);
  }
  const index = db(imported.data);
  try {
    index.prepare("ATTACH DATABASE ? AS baseline").run(join(snapshot.data, "index.db"));
    const matched = index.prepare(`SELECT sum(min(a.copies,b.copies)) AS exact FROM (
    SELECT agent,session_id,sender,at,text,count(*) AS copies FROM main.message GROUP BY 1,2,3,4,5
  ) a JOIN (
    SELECT agent,session_id,sender,at,text,count(*) AS copies FROM baseline.message WHERE NOT sidechain GROUP BY 1,2,3,4,5
  ) b USING(agent,session_id,sender,at,text)`);
    const exact = matched.get()?.exact;
    console.error("Reading import", { exact });
    assert.equal(exact, 4257);
    for (const table of ["tool_call", "file_write"])
      assert.equal(index.prepare("SELECT count(*) AS n FROM main." + table).get()?.n, 0);
  } finally {
    index.close();
  }
}

replay("archive");
replay("full");
readingCopy();
console.error(dir);
