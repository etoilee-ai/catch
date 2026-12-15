// Downloads the SWE-chat sessions that each fixtures/retrieval-eval/<set>-corpus.json lists and lays
// them out as one person's agent home, where Claude Code and Codex keep their sessions, for the
// retrieval evaluation's task set of that name (fixtures/retrieval-eval/README.md). All manifests
// and project mappings are separately supplied local inputs.
//
// The dataset is gated: accept its terms on Hugging Face, then run with HF_TOKEN set to a token
// that can read it. Downloads are kept, so running again only lays the home out anew.
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { download } from "../download.ts";

type Session = { agent: "claude-code" | "codex"; path: string };
type Manifest = { dataset: string; revision: string; sessions: Session[] };

const root = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const fixtures = join(root, "fixtures/retrieval-eval");
const suffix = "-corpus.json";
const quality = process.argv[2] === "quality60";
const sets = quality
  ? ["quality60"]
  : readdirSync(fixtures)
      .filter((name) => name.endsWith(suffix))
      .sort()
      .map((name) => name.slice(0, -suffix.length));
if (!sets.length || (quality && !existsSync(join(fixtures, "quality60/corpus.json"))))
  throw new Error("Missing local corpus manifest. See fixtures/retrieval-eval/README.md");
for (const set of sets) await fetchSet(set);

async function fetchSet(set: string) {
  const manifest = JSON.parse(
    readFileSync(join(fixtures, quality ? "quality60/corpus.json" : set + suffix), "utf8"),
  ) as Manifest;
  if (quality && !existsSync(join(fixtures, "quality60/projects.json")))
    throw new Error("Missing local projects.json. See fixtures/retrieval-eval/README.md");
  const assignments: { session: string; project: string }[] = quality
    ? JSON.parse(readFileSync(join(fixtures, "quality60/projects.json"), "utf8"))
    : [];
  const projects = new Map(assignments.map(({ session, project }) => [session, project]));
  const token = process.env.HF_TOKEN;
  // The eval's task set copies its home from here and checks it against the list.
  const corpus = join(root, "target/retrieval-eval", set);
  const downloads = join(corpus, "downloads");
  mkdirSync(downloads, { recursive: true });
  const queue = [...manifest.sessions];
  let done = 0;
  // A few at once: the files are a few megabytes each, and the largest tens of megabytes.
  await Promise.all(
    Array.from({ length: 4 }, async () => {
      for (let session = queue.shift(); session; session = queue.shift()) {
        const file = join(downloads, basename(session.path));
        if (!existsSync(file)) {
          if (!token)
            throw new Error(
              `Accept the terms of https://huggingface.co/datasets/${manifest.dataset}, then set HF_TOKEN to a token that can read it`,
            );
          const url = `https://huggingface.co/datasets/${manifest.dataset}/resolve/${manifest.revision}/${session.path}`;
          await download(url, `${file}.part`, { headers: { Authorization: `Bearer ${token}` } });
          renameSync(`${file}.part`, file);
        }
        done += 1;
        if (done % 50 === 0)
          console.error(`${set}: ${done} of ${manifest.sessions.length} sessions downloaded`);
      }
    }),
  );

  const home = join(corpus, "home");
  rmSync(home, { recursive: true, force: true });
  for (const session of manifest.sessions) {
    const project = projects.get(basename(session.path, ".jsonl"));
    if (quality && !project) throw new Error(`Missing project for ${session.path}`);
    const { path, text } = layOut(
      session,
      readFileSync(join(downloads, basename(session.path)), "utf8"),
      project,
    );
    mkdirSync(dirname(join(home, path)), { recursive: true });
    writeFileSync(join(home, path), text);
  }
  console.error(`${set}: laid out ${manifest.sessions.length} sessions in ${home}`);
}

/**
 * Where the session's agent keeps it in a home, and its text with its owner's home written as
 * `/Users/me`: the dataset's users become one person, whose projects they are.
 */
function layOut(session: Session, text: string, project?: string) {
  if (project) text = text.replaceAll("\r\n", "\n").replaceAll("\r", "\n");
  const lines = text.split("\n");
  const records = function* () {
    for (const line of lines) if (line.trim()) yield JSON.parse(line) as Record<string, unknown>;
  };
  let cwd: string | undefined;
  let path: string | undefined;
  if (session.agent === "codex") {
    const meta = records().next().value as {
      type?: string;
      payload?: { id: string; timestamp: string; cwd: string };
    };
    if (meta?.type !== "session_meta" || !meta.payload)
      throw new Error(`${session.path}: no session_meta first`);
    const { id, timestamp, cwd: dir } = meta.payload;
    if (
      project &&
      (id !== basename(session.path, ".jsonl") || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d/.test(timestamp))
    )
      throw new Error(`Invalid session for ${session.path}`);
    cwd = dir;
    const [year, month, day] = timestamp.slice(0, 10).split("-");
    path = `.codex/sessions/${year}/${month}/${day}/rollout-${timestamp.slice(0, 19).replaceAll(":", "-")}-${id}.jsonl`;
  } else {
    for (const record of records()) {
      if (typeof record.cwd !== "string" || typeof record.sessionId !== "string") continue;
      if (project && (!record.cwd || record.sessionId !== basename(session.path, ".jsonl"))) continue;
      if (record.sessionId !== basename(session.path, ".jsonl"))
        throw new Error(`${session.path}: records session ${record.sessionId}`);
      cwd = record.cwd;
      break;
    }
  }
  // The independent quality sample includes Linux homes and nested checkouts.
  if (project) {
    if (!cwd) throw new Error(`Missing cwd for ${session.path}`);
    const canonical = "/Users/me/projects/" + project;
    path ??= `.claude/projects/${canonical.replace(/[^A-Za-z0-9]/g, "-")}/${basename(session.path)}`;
    if (cwd.length > 1) text = text.replaceAll(JSON.stringify(cwd).slice(1, -1), canonical);
    return { path, text: text.replace(/\/(Users|home)\/[^/\s"\\]+(?=\/)/g, "/Users/me") };
  }
  const owner = cwd?.match(/^\/Users\/[^/]+/)?.[0];
  if (!cwd || !owner) throw new Error(`${session.path}: not run in a macOS home directory`);
  const me = (value: string) => "/Users/me" + value.slice(owner.length);
  // Claude Code names a project's directory after its working directory, every other character a dash.
  path ??= `.claude/projects/${me(cwd).replace(/[^A-Za-z0-9]/g, "-")}/${basename(session.path)}`;
  const escaped = owner.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  // Only the whole name: `/Users/ann` must not rewrite `/Users/anna`.
  return { path, text: text.replace(new RegExp(`${escaped}(?=[/"\\\\\\s]|$)`, "gm"), "/Users/me") };
}
