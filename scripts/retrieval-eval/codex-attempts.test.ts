import { store } from "./snapshot.ts";
import assert from "node:assert/strict";
import { mkdirSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { executable, attempt, checkSetup, fingerprints } from "./codex-attempts.ts";

test("a resume skips successful arms and never overwrites a failed attempt", () => {
  const dir = mkdtempSync(join(tmpdir(), "catch-attempt-"));
  try {
    checkSetup(dir, { snapshot: "a" }, false);
    const b = attempt(dir, "q-B")!,
      d = attempt(dir, "q-D")!;
    writeFileSync(b.file, "completed");
    b.finish({ answer: "ok" });
    writeFileSync(d.file, "failed");
    writeFileSync(d.file + ".log", "error");
    assert.throws(() => checkSetup(dir, { snapshot: "b" }, true), /changed/);
    checkSetup(dir, { snapshot: "a" }, true);
    assert.equal(attempt(dir, "q-B"), null);
    const retry = attempt(dir, "q-D")!;
    assert(!existsSync(retry.file));
    assert.equal(readFileSync(d.file, "utf8"), "failed");
    assert.equal(readFileSync(d.file + ".log", "utf8"), "error");
    writeFileSync(retry.file, "completed");
    retry.finish({ answer: "ok" });
    assert.equal(attempt(dir, "q-D"), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a changed reading copy or uncheckpointed record prevents a resume", () => {
  const dir = mkdtempSync(join(tmpdir(), "catch-resume-"));
  try {
    const library = join(dir, "library");
    mkdirSync(library);
    mkdirSync(join(library, "project"));
    const file = join(library, "project", "a.md");
    writeFileSync(file, "body");
    for (const name of store) writeFileSync(join(dir, name), "snapshot");
    checkSetup(dir, fingerprints(dir, library), false);
    writeFileSync(file, "changed");
    assert.throws(() => checkSetup(dir, fingerprints(dir, library), true), /changed/);
    writeFileSync(file, "body");
    writeFileSync(join(dir, "archive.db-wal"), "wal");
    assert.throws(() => checkSetup(dir, fingerprints(dir, library), true), /changed/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("every resumed trial receives the same bytes whose hash was verified", () => {
  const dir = mkdtempSync(join(tmpdir(), "catch-binary-"));
  try {
    const saved = join(dir, "catch");
    writeFileSync(saved, "original");
    checkSetup(dir, { binary: executable(saved).hash }, false);
    const tool = executable(saved);
    checkSetup(dir, { binary: tool.hash }, true);
    writeFileSync(saved, "replacement");
    const dest = join(dir, "trial");
    tool.install(dest);
    assert.equal(readFileSync(dest, "utf8"), "original");
    assert.throws(() => checkSetup(dir, { binary: executable(saved).hash }, true), /changed/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a setup with no ripgrep fingerprint cannot silently combine incompatible paid runs", () => {
  const dir = mkdtempSync(join(tmpdir(), "catch-legacy-"));
  try {
    checkSetup(dir, { mode: "--run-paid", binary: "a" }, false);
    const original = readFileSync(join(dir, "setup.json"), "utf8");
    assert.throws(
      () => checkSetup(dir, { mode: "--run-paid", binary: "a", ripgrep: "b" }, true),
      /no ripgrep fingerprint/,
    );
    assert.equal(readFileSync(join(dir, "setup.json"), "utf8"), original);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("resuming cannot combine results across launcher or scoring revisions", () => {
  const dir = mkdtempSync(join(tmpdir(), "catch-method-"));
  try {
    const library = join(dir, "library");
    mkdirSync(library);
    for (const name of store) writeFileSync(join(dir, name), "snapshot");
    const scripts = join(dir, "scripts");
    mkdirSync(scripts);
    for (const name of ["codex-quality.ts", "agent-score.ts", "shell-audit.ts"])
      writeFileSync(join(scripts, name), "first");
    const inputs = () => fingerprints(dir, library, scripts);
    checkSetup(dir, inputs(), false);
    for (const name of ["codex-quality.ts", "agent-score.ts", "shell-audit.ts"]) {
      writeFileSync(join(scripts, name), "second");
      assert.throws(() => checkSetup(dir, inputs(), true), /changed/);
      writeFileSync(join(scripts, name), "first");
    }
    checkSetup(dir, inputs(), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
