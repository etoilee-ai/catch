import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { readConversations } from "./windows-library.ts";

test("Windows uninstall checks read project conversations alongside the library guide", (t) => {
  const root = mkdtempSync(join(tmpdir(), "catch-library-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, "AGENTS.md"), "Library guide");
  const expected = new Map<string, Buffer>();
  for (const project of ["one", "two"]) {
    mkdirSync(join(root, project));
    const relative = join(project, "chat.md");
    writeFileSync(join(root, relative), project);
    expected.set(relative, Buffer.from(project));
  }
  assert.deepEqual(readConversations(root), expected);
});
