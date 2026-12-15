import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, lstatSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

const repository = fileURLToPath(new URL("../../", import.meta.url));
const sources = [
  {
    agent: "claude-code",
    directory: ".claude",
    input: "fixtures/claude-code/2.1.328/projects/-home-user/4f6a2b1e-1d3c-4e8a-9b7f-2c5d8e0a1b3c.jsonl",
    output: "projects/smoke/4f6a2b1e-1d3c-4e8a-9b7f-2c5d8e0a1b3c.jsonl",
    lines: [3, 15],
  },
  {
    agent: "codex",
    directory: ".codex",
    input:
      "fixtures/codex/0.118.0/sessions/2026/04/20/rollout-2026-04-20T16-43-30-019dabc6-8fef-7681-a054-b5bb75fcb97d.jsonl",
    output: "sessions/2026/04/20/rollout-2026-04-20T16-43-30-019dabc6-8fef-7681-a054-b5bb75fcb97d.jsonl",
    lines: [1, 7, 11],
  },
] as const;

type SessionRecord = {
  type: string;
  cwd?: string;
  sessionId?: string;
  message?: { content: string | { type: string; text?: string }[] };
  payload?: {
    id?: string;
    cwd?: string;
    type?: string;
    message?: string;
    role?: string;
    content?: { type: string; text?: string }[];
  };
};
type Session = { agent: string; id: string; prompt: string; reply: string };
export type Fixture = ReturnType<typeof prepareFixture>;

const digest = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");
const text = (value: unknown): string => {
  if (typeof value !== "string" || !value)
    throw new Error("The selected text fixture changed; review its rows");
  return value;
};

/** Select real checked-in text records, avoiding tools and external artifact paths entirely. */
export function prepareFixture(home: string) {
  const project = join(home, "project");
  mkdirSync(project, { recursive: true });
  writeFileSync(join(project, "package.json"), '{"private":true}\n');
  const originalHashes: { path: string; hash: string }[] = [];
  const sessions: Session[] = [];
  for (const source of sources) {
    const path = join(repository, source.input);
    const original = readFileSync(path, "utf8");
    originalHashes.push({ path, hash: digest(original) });
    const lines = original.trimEnd().split("\n");
    const records = source.lines.map((line) => JSON.parse(lines[line - 1]) as SessionRecord);
    if (source.agent === "claude-code") {
      assert.equal(records[0].type, "user");
      assert.equal(records[1].type, "assistant");
      const content = records[1].message?.content;
      assert.ok(Array.isArray(content) && content.length === 1 && content[0].type === "text");
      sessions.push({
        agent: source.agent,
        id: text(records[0].sessionId),
        prompt: text(records[0].message?.content),
        reply: text(content[0].text),
      });
    } else {
      assert.equal(records[0].type, "session_meta");
      assert.equal(records[1].payload?.type, "user_message");
      assert.equal(records[2].type, "response_item");
      assert.equal(records[2].payload?.type, "message");
      assert.equal(records[2].payload?.role, "assistant");
      const content = records[2].payload?.content;
      assert.ok(content?.length === 1 && content[0].type === "output_text");
      sessions.push({
        agent: source.agent,
        id: text(records[0].payload?.id),
        prompt: text(records[1].payload?.message),
        reply: text(content[0].text),
      });
    }
    // Grouping stops at this temporary HOME; no fixture points discovery at a real project.
    for (const record of records) {
      if (record.cwd) record.cwd = project;
      if (record.payload?.cwd) record.payload.cwd = project;
    }
    const output = join(home, source.directory, source.output);
    mkdirSync(dirname(output), { recursive: true });
    writeFileSync(output, records.map((record) => JSON.stringify(record)).join("\n") + "\n");
  }
  return { home, project, sessions, originalHashes, sourceHash: sourceHash(home) };
}

function sourceHash(home: string) {
  const hash = createHash("sha256");
  const walk = (directory: string) => {
    for (const name of readdirSync(directory).sort()) {
      const path = join(directory, name);
      const entry = lstatSync(path);
      if (entry.isDirectory()) walk(path);
      else {
        assert.ok(entry.isFile(), "A source gained a symlink or special file");
        hash.update(relative(home, path)).update("\0").update(readFileSync(path)).update("\0");
      }
    }
  };
  for (const source of sources) walk(join(home, source.directory));
  walk(join(home, "project"));
  return hash.digest("hex");
}

export function assertSourcesUnchanged(fixture: Fixture) {
  assert.equal(sourceHash(fixture.home), fixture.sourceHash, "The app changed an isolated agent source");
  for (const original of fixture.originalHashes)
    assert.equal(digest(readFileSync(original.path)), original.hash, "A checked-in fixture changed");
}

/** The harness retires one synthetic source only after the old writer has stopped. Its archived
 * conversation must survive the upgrade; rebuilding an empty profile cannot reconstruct it. */
export function retireSource(fixture: Fixture): Fixture {
  assertSourcesUnchanged(fixture);
  const source = sources[0];
  unlinkSync(join(fixture.home, source.directory, source.output));
  return { ...fixture, sourceHash: sourceHash(fixture.home) };
}

/** A read-only probe also works with stable packages predating the health log protocol. */
export function verifyProfile(data: string, fixture: Fixture) {
  const archive = new DatabaseSync(join(data, "archive.db"), { readOnly: true });
  try {
    const index = new DatabaseSync(join(data, "index.db"), { readOnly: true });
    try {
      const rows = index
        .prepare(
          "SELECT agent, session_id AS id, first_prompt AS prompt, last_message AS reply FROM session ORDER BY agent, session_id",
        )
        .all();
      assert.deepEqual(
        rows.map((row) => ({ ...row })),
        fixture.sessions,
        "Both fixture sessions must be indexed verbatim",
      );
      const archived = archive.prepare("SELECT id, version, record_count FROM source_file ORDER BY id").all();
      assert.equal(archived.length, 2, "Both source files must be archived");
      assert.equal(
        archived.reduce((sum, row) => sum + Number(row.record_count), 0),
        5,
        "All selected records must be durable",
      );
      const progress = index
        .prepare(
          "SELECT file_id AS id, version, next_seq AS record_count FROM file_progress ORDER BY file_id",
        )
        .all();
      assert.deepEqual(progress, archived, "Indexing must reach the committed end of both archives");
      for (const db of [archive, index])
        assert.deepEqual(Object.values(db.prepare("PRAGMA quick_check").get()!), ["ok"]);
    } finally {
      index.close();
    }
    const settings = new DatabaseSync(join(data, "settings.db"), { readOnly: true });
    try {
      assert.deepEqual(Object.values(settings.prepare("PRAGMA quick_check").get()!), ["ok"]);
    } finally {
      settings.close();
    }
  } finally {
    archive.close();
  }
}
