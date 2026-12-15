import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Snapshot } from "./snapshot.ts";

type Session = { agent: string; session_id: string };
type Transcript = Session & {
  project: string | null;
  project_pending: boolean;
  total: number;
  messages: { message: number; said: string; at: string | null; text: string }[];
};

export function readCli<T>(snapshot: Snapshot, binary: string, args: string[]): T {
  const env = {
    ...process.env,
    HOME: snapshot.home,
    USERPROFILE: snapshot.home,
    CATCH_DATA_DIR: snapshot.data,
    CLAUDE_CONFIG_DIR: join(snapshot.home, ".claude"),
    CODEX_HOME: join(snapshot.home, ".codex"),
  };
  const result = spawnSync(binary, ["--json", ...args], {
    env,
    encoding: "utf8",
    maxBuffer: 128 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  if (result.status !== 0 && result.status !== 1) throw new Error(result.stderr || "catch failed");
  return JSON.parse(result.stdout) as T;
}

// Enumeration uses the same visibility predicates as catch search. Message content goes through
// the CLI so that ordering, redaction and sidechain filtering are identical in both arms.
export function visibleSessions(data: string): Session[] {
  return libraryScope(data)
    .filter((row) => !row.archived && !row.hidden)
    .map(({ agent, session_id }) => ({ agent, session_id }));
}

export function libraryScope(data: string) {
  const db = new DatabaseSync(join(data, "index.db"), { readOnly: true });
  try {
    db.prepare("ATTACH DATABASE ? AS settings").run(join(data, "settings.db"));
    return db
      .prepare(`SELECT agent, session_id, archived,
      EXISTS (SELECT 1 FROM settings.project_edit e WHERE e.project_id = s.project_id AND e.hidden) AS hidden
      FROM visible_session s ORDER BY agent, session_id`)
      .all() as (Session & { archived: number; hidden: number })[];
  } finally {
    db.close();
  }
}

export function writeLibrary(snapshot: Snapshot, binary: string, dir: string) {
  mkdirSync(dir);
  const files = new Map<string, Session>();
  const contents = ["# Conversations", ""];
  for (const session of visibleSessions(snapshot.data)) {
    const read = readCli<Transcript>(snapshot, binary, ["messages", session.agent, session.session_id]);
    if (read.total !== read.messages.length) throw new Error("Incomplete catch messages output");
    if (!read.total) continue;
    const file = `conversation-${String(files.size + 1).padStart(5, "0")}.md`;
    writeFileSync(join(dir, file), encode(read));
    files.set(file, session);
    const first = read.messages[0].text.replace(/\s+/g, " ").trim().slice(0, 100);
    contents.push(`- [${session.agent} · ${session.session_id}](${file}) — ${first}`);
  }
  writeFileSync(join(dir, "README.md"), contents.join("\n") + "\n");
  return files;
}

// Escape only potential message headings, including already escaped ones. Keep the text searchable.
const literalHeading = /^(\\*)## #/gm;

export function encode(read: Transcript) {
  const lines = [
    `# ${read.agent} · ${read.session_id}`,
    "",
    `Project: ${read.project ?? (read.project_pending ? "(pending)" : "(unclassified)")}`,
    "",
  ];
  for (const msg of read.messages)
    lines.push(
      `## #${msg.message} · ${msg.said}${msg.at ? " · " + msg.at : ""}`,
      "",
      msg.text.replace(literalHeading, "\\$&"),
      "",
    );
  return lines.join("\n");
}

export function decode(body: string) {
  const heading = /^# (claude-code|codex) · ([\w-]+)\n\nProject: ([^\n]+)\n\n/.exec(body);
  assert(heading);
  const [, agent, id, project] = heading;
  const text = body.slice(heading[0].length);
  const sections = [...text.matchAll(/^## #(\d+) · (prompt|reply)(?: · ([^\n]+))?\n\n/gm)];
  assert.equal(sections[0]?.index, 0);
  const messages = sections.map((match, i) => {
    assert.equal(Number(match[1]), i + 1);
    const chunk = text.slice(match.index! + match[0].length, sections[i + 1]?.index);
    const separator = i + 1 === sections.length ? "\n" : "\n\n";
    assert(chunk.endsWith(separator));
    return {
      message: i + 1,
      said: match[2],
      at: match[3] ?? null,
      text: chunk
        .slice(0, -separator.length)
        .replace(literalHeading, (line) => (line.startsWith("\\") ? line.slice(1) : line)),
    };
  });
  return { agent, id, project, messages };
}
