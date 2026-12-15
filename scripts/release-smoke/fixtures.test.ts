import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { assertSourcesUnchanged, prepareFixture, verifyProfile } from "./fixtures.ts";

test("a legacy profile needs all durable sessions and index progress, without new health logs", () => {
  const root = mkdtempSync(join(tmpdir(), "catch-smoke-probe-"));
  try {
    const fixture = prepareFixture(join(root, "home"));
    const data = join(root, "data");
    mkdirSync(data);
    assert.throws(() => verifyProfile(data, fixture));
    const archive = new DatabaseSync(join(data, "archive.db"));
    const index = new DatabaseSync(join(data, "index.db"));
    const settings = new DatabaseSync(join(data, "settings.db"));
    try {
      archive.exec(
        "CREATE TABLE source_file(id INTEGER, version INTEGER, record_count INTEGER); INSERT INTO source_file VALUES(1,1,2),(2,1,3)",
      );
      index.exec(
        "CREATE TABLE session(agent TEXT, session_id TEXT, first_prompt TEXT, last_message TEXT); CREATE TABLE file_progress(file_id INTEGER, version INTEGER, next_seq INTEGER); INSERT INTO file_progress VALUES(1,1,2),(2,1,2)",
      );
      for (const session of fixture.sessions)
        index
          .prepare("INSERT INTO session VALUES(?,?,?,?)")
          .run(session.agent, session.id, session.prompt, session.reply);
      assert.throws(() => verifyProfile(data, fixture), /committed end/);
      index.exec("UPDATE file_progress SET next_seq=3 WHERE file_id=2");
      verifyProfile(data, fixture);
      index.exec("DELETE FROM session WHERE agent='codex'");
      assert.throws(() => verifyProfile(data, fixture), /indexed verbatim/);
    } finally {
      settings.close();
      index.close();
      archive.close();
    }
    assertSourcesUnchanged(fixture);
    writeFileSync(join(fixture.home, ".codex", "unexpected.json"), "{}");
    assert.throws(() => assertSourcesUnchanged(fixture), /changed an isolated agent source/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
