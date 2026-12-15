import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { copyDatabase, copyReplayInputs } from "./snapshot.ts";

test("trial copies retain committed WAL rows and open without writable sidecars", () => {
  const dir = mkdtempSync(join(tmpdir(), "catch-copy-"));
  const source = join(dir, "source.db");
  const db = new DatabaseSync(source);
  try {
    db.exec("PRAGMA journal_mode=WAL; CREATE TABLE t (n); INSERT INTO t VALUES (42)");
    const writablePath = join(dir, "writable.db");
    copyDatabase(source, writablePath, "writable");
    const writable = new DatabaseSync(writablePath);
    try {
      assert.equal(writable.prepare("SELECT n FROM t").get()?.n, 42);
      writable.exec("UPDATE t SET n=43");
      assert.equal(db.prepare("SELECT n FROM t").get()?.n, 42);
    } finally {
      writable.close();
    }
    for (const name of ["live", "checkpointed"]) {
      if (name === "checkpointed") db.close();
      const path = join(dir, name + ".db");
      copyDatabase(source, path, "read-only");
      const trial = new DatabaseSync(path, { readOnly: true });
      try {
        assert.equal(trial.prepare("SELECT n FROM t").get()?.n, 42);
        assert.equal(trial.prepare("PRAGMA journal_mode").get()?.journal_mode, "delete");
      } finally {
        trial.close();
      }
    }
  } finally {
    if (db.isOpen) db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("offline replay includes committed archive and settings records but never the old index", () => {
  const dir = mkdtempSync(join(tmpdir(), "catch-replay-"));
  const databases = ["settings.db", "archive.db"];
  const sources = databases.map((file) => new DatabaseSync(join(dir, file)));
  try {
    for (const db of sources) db.exec("PRAGMA journal_mode=WAL; CREATE TABLE t(n); INSERT INTO t VALUES(42)");
    writeFileSync(join(dir, "profile-state"), "profile");
    writeFileSync(join(dir, "index.db"), "old");
    for (const mode of ["archive", "full"] as const) {
      const dest = join(dir, mode);
      mkdirSync(dest);
      copyReplayInputs(dir, dest, mode);
      assert.equal(readFileSync(join(dest, "profile-state"), "utf8"), "profile");
      assert(!existsSync(join(dest, "index.db")));
      for (const file of databases) {
        const path = join(dest, file);
        if (mode === "full" && file === "archive.db") {
          assert(!existsSync(path));
          continue;
        }
        const db = new DatabaseSync(path);
        try {
          assert.equal(db.prepare("SELECT n FROM t").get()?.n, 42);
        } finally {
          db.close();
        }
      }
    }
  } finally {
    for (const db of sources) db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
