import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { digest } from "./quality60.ts";
import { store } from "./snapshot.ts";

export function fingerprints(data: string, library: string, scripts = import.meta.dirname) {
  const hash = (file: string) => digest(readFileSync(file));
  const files = store.flatMap((f) => {
    const path = join(data, f);
    return [[f, hash(path)], ...(existsSync(path + "-wal") ? [[f + "-wal", hash(path + "-wal")]] : [])];
  });
  const documents = readdirSync(library, { recursive: true, withFileTypes: true })
    .map((entry) => {
      assert(entry.isDirectory() || entry.isFile(), "Unexpected library link");
      return entry;
    })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name).slice(library.length + 1))
    .sort()
    .map((name) => [name, hash(join(library, name))]);
  // The launcher defines sandbox and model settings. The scorer determines
  // which classifications are persisted and reused on resume.
  const method = readdirSync(scripts)
    .filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts"))
    .sort()
    .map((name) => [name, hash(join(scripts, name))]);
  return {
    files: Object.fromEntries(files),
    documents: Object.fromEntries(documents),
    method: Object.fromEntries(method),
    node: process.version,
    shellParser: JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8"))
      .devDependencies["sh-syntax"],
  };
}

export function checkSetup(out: string, meta: object, resume: boolean) {
  const setup = join(out, "setup.json");
  if (!resume) {
    writeFileSync(setup, JSON.stringify(meta, null, 2), { flag: "wx" });
    return;
  }
  const saved = JSON.parse(readFileSync(setup, "utf8"));
  if ("ripgrep" in meta && !saved.ripgrep)
    throw new Error(
      "This legacy setup has no ripgrep fingerprint. Keep its results separate. To collect a comparable set, start a new run without --resume.",
    );
  assert.deepEqual(
    meta,
    saved,
    "Trial inputs changed. Resume with the original snapshot, tools and evaluation scripts.",
  );
}

// Only a fully written review marks an arm complete. Each attempt owns its log and trace.
export function attempt(out: string, label: string, onComplete?: (path: string) => void) {
  const stem = join(out, label);
  for (let n = 1; ; n++) {
    const file = stem + (n === 1 ? "" : ".attempt-" + n) + ".jsonl";
    const result = file + ".review.json";
    if (existsSync(result)) {
      assert(existsSync(file), "Missing trace for " + label);
      onComplete?.(result);
      return null;
    }
    if (existsSync(file) || existsSync(file + ".log")) continue;
    return {
      file,
      number: n,
      finish(review: object) {
        writeFileSync(result + ".partial", JSON.stringify(review, null, 2), { flag: "wx" });
        renameSync(result + ".partial", result);
      },
    };
  }
}

// A later workspace build must not change the executable after the setup check.
export function executable(path: string) {
  const bytes = readFileSync(path);
  return {
    hash: digest(bytes),
    install(destination: string) {
      writeFileSync(destination, bytes, { flag: "wx", mode: 0o755 });
    },
  };
}
