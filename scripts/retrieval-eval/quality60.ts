// Frozen inputs and isolated snapshots for the Markdown recovery experiments.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
} from "node:fs";
import { join, sep } from "node:path";
import { buildCatch, fixtures, root, prepareHome, sync, type HomeCopy } from "./snapshot.ts";
import { writeLibrary } from "./markdown.ts";
import type { Task, Evidence } from "./agent-score.ts";

export const quality = join(fixtures, "quality60");
export const taskFile = join(quality, "tasks.json");
export const digest = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");

export type Question = Omit<Task, "evidence"> & {
  facts: string[];
  evidence: (Evidence & { message: number })[][];
};
export function frozenTasks() {
  for (const file of ["tasks.json", "corpus.json", "protocol.md", "frozen.sha256"]) {
    if (!existsSync(join(quality, file)))
      throw new Error(`Missing local quality60/${file}. See fixtures/retrieval-eval/README.md`);
  }
  for (const line of readFileSync(join(quality, "frozen.sha256"), "utf8").trim().split(/\r?\n/)) {
    const [hash, file] = line.split("  ");
    assert.equal(digest(readFileSync(join(root, file))), hash, file);
  }
  const { tasks } = JSON.parse(readFileSync(taskFile, "utf8")) as { tasks: Question[] };
  assert.equal(tasks.length, 60);
  for (const task of tasks) assert.equal(task.evidence.length, task.facts.length, task.id);
  return tasks;
}

// Hash the normalized paths and contents from the historical run, independent of SQLite page layout.
export function verifyHome(home: string) {
  const paths = readdirSync(home, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) =>
      join(entry.parentPath, entry.name)
        .slice(home.length + 1)
        .split(sep)
        .join("/"),
    )
    .sort();
  assert.equal(paths.length, 151);
  const hash = createHash("sha256");
  for (const path of paths)
    hash.update(path).update(
      createHash("sha256")
        .update(readFileSync(join(home, path)))
        .digest(),
    );
  assert.equal(
    hash.digest("hex"),
    "f6be7ce95d7425f3e33d0461f7b7d935616e051f3c4b1638c9cc16d68acfd71e",
    "SWE-chat input differs from the original quality60 home",
  );
}

export function experiment(set: "pilot" | "quality60") {
  const built = buildCatch();
  const parent = join(root, "target");
  mkdirSync(parent, { recursive: true });
  const dir = mkdtempSync(join(parent, set + "-"));
  // Workspace tests may replace the debug CLI with a test-only build during a run.
  const binary = join(dir, "catch");
  copyFileSync(built, binary);
  const snapshot = { home: join(dir, "home"), data: join(dir, "data") };
  const copies: HomeCopy[] =
    set === "pilot"
      ? JSON.parse(readFileSync(join(fixtures, "pilot.json"), "utf8")).home
      : [{ from: "../../target/retrieval-eval/quality60/home", to: "." }];
  prepareHome(snapshot, copies);
  if (set === "quality60") verifyHome(snapshot.home);
  sync(snapshot, binary);
  const library = join(dir, "library");
  const files = writeLibrary(snapshot, binary, library);
  assert.equal(files.size, set === "pilot" ? 15 : 149);
  // The archive's recorded paths must also disappear before replay.
  renameSync(snapshot.home, join(dir, "offline"));
  return { dir, binary, snapshot, library, files };
}
