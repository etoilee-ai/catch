import { DatabaseSync } from "node:sqlite";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const root = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
export const fixtures = join(root, "fixtures/retrieval-eval");
export type HomeCopy = { from: string; to: string; replace?: Record<string, string> };
export type Snapshot = { home: string; data: string };

export function buildCatch(): string {
  const built = spawnSync("cargo", ["build", "-q", "-p", "catch-cli"], { cwd: root, stdio: "inherit" });
  if (built.status !== 0) throw new Error("cargo build -p catch-cli failed");
  return join(process.env.CARGO_TARGET_DIR ?? join(root, "target"), "debug", "catch");
}

/**
 * The task set's agent home and the store `catch sync` builds from it, as the retrieval test builds
 * its snapshot, kept until the binary, the task set or a file its home copies changes.
 */
export function takeSnapshot(setName: string, taskSet: { home: HomeCopy[] }, catchBinary: string): Snapshot {
  const dir = join(root, "target/agent-eval", setName, "snapshot");
  const snap = { home: join(dir, "home"), data: join(dir, "data") };
  const stamp = createHash("sha256")
    .update(
      JSON.stringify([
        statSync(catchBinary).mtimeMs,
        readFileSync(join(fixtures, `${setName}.json`), "utf8"),
        taskSet.home.map((copy) => listing(resolve(fixtures, copy.from))),
      ]),
    )
    .digest("hex");
  if (existsSync(join(dir, "stamp")) && readFileSync(join(dir, "stamp"), "utf8") === stamp) return snap;
  rmSync(dir, { recursive: true, force: true });
  prepareHome(snap, taskSet.home);
  console.error(`${setName}: syncing the snapshot`);
  sync(snap, catchBinary);
  writeFileSync(join(dir, "stamp"), stamp);
  return snap;
}

export function prepareHome(snap: Snapshot, copies: HomeCopy[]) {
  mkdirSync(snap.data, { recursive: true });
  const home = JSON.stringify(snap.home).slice(1, -1);
  for (const copy of copies) {
    const replace = Object.entries(copy.replace ?? {}).map(([from, to]) => [
      from,
      to.replaceAll("{home}", home),
    ]);
    copyInto(resolve(fixtures, copy.from), join(snap.home, copy.to), replace);
  }
}

export function sync(snap: Snapshot, catchBinary: string) {
  const env = { ...process.env, HOME: snap.home, USERPROFILE: snap.home, CATCH_DATA_DIR: snap.data };
  Object.assign(env, {
    CLAUDE_CONFIG_DIR: join(snap.home, ".claude"),
    CODEX_HOME: join(snap.home, ".codex"),
  });
  const result = spawnSync(catchBinary, ["sync"], { env, encoding: "utf8" });
  if (result.status !== 0 || /could not read/.test(result.stdout + result.stderr))
    throw new Error(`catch sync on the snapshot: ${result.stdout}${result.stderr}`);
  return result.stdout;
}

/** Each file under `path` with its size and modification time, which a new download changes. */
function listing(path: string): [string, number, number][] {
  const files = statSync(path).isDirectory()
    ? readdirSync(path, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => join(entry.parentPath, entry.name))
    : [path];
  return files
    .map((file): [string, number, number] => {
      const stat = statSync(file);
      return [relative(path, file), stat.size, stat.mtimeMs];
    })
    .sort((a, b) => a[0].localeCompare(b[0]));
}

function copyInto(from: string, to: string, replace: string[][]) {
  if (statSync(from).isDirectory()) {
    mkdirSync(to, { recursive: true });
    for (const entry of readdirSync(from)) copyInto(join(from, entry), join(to, entry), replace);
  } else if (replace.length === 0) copyFileSync(from, to);
  else
    writeFileSync(
      to,
      replace.reduce((text, [a, b]) => text.replaceAll(a, b), readFileSync(from, "utf8")),
    );
}

export function copyDatabase(source: string, path: string, access: "writable" | "read-only") {
  copyFileSync(source, path);
  if (existsSync(source + "-wal")) copyFileSync(source + "-wal", path + "-wal");
  if (access === "writable") return;
  // The snapshot is quiescent. Fold its committed WAL into the copy before taking away write access.
  const db = new DatabaseSync(path);
  try {
    if (db.prepare("PRAGMA journal_mode = DELETE").get()?.journal_mode !== "delete")
      throw new Error("Could not prepare read-only trial database");
  } finally {
    db.close();
  }
}

export const store = ["index.db", "archive.db", "settings.db", "profile-state"];
export function copyStore(source: string, data: string, access: "writable" | "read-only") {
  for (const name of store) {
    const from = join(source, name),
      to = join(data, name);
    if (name === "profile-state") copyFileSync(from, to);
    else copyDatabase(from, to, access);
  }
}

export function copyReplayInputs(source: string, destination: string, mode: "archive" | "full") {
  copyFileSync(join(source, "profile-state"), join(destination, "profile-state"));
  copyDatabase(join(source, "settings.db"), join(destination, "settings.db"), "writable");
  if (mode === "archive")
    copyDatabase(join(source, "archive.db"), join(destination, "archive.db"), "writable");
}
