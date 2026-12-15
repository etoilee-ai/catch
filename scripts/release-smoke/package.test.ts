import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createScratch } from "./package.ts";

test("the installed app and isolated profiles use a canonical path even under a symlinked temp root", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "catch-smoke-symlink-")));
  try {
    const actual = join(root, "actual");
    const linked = join(root, "linked");
    mkdirSync(actual);
    symlinkSync(actual, linked, process.platform === "win32" ? "junction" : "dir");
    const scratch = createScratch(linked);
    assert.equal(scratch, realpathSync(scratch));
    assert.ok(scratch.startsWith(actual + "/") || scratch.startsWith(actual + "\\"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
