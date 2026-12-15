import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import test from "node:test";

test("every recorder COPY input enters the allowlisted Docker context (docs/agent-format-drift.md)", () => {
  const read = (file: string) => readFileSync(new URL(file, import.meta.url), "utf8");
  const allowed = new Set(
    read(".dockerignore")
      .split("\n")
      .filter((line) => line.startsWith("!")),
  );
  for (const line of read("Dockerfile")
    .split("\n")
    .filter((instruction) => instruction.startsWith("COPY "))) {
    const sources = line
      .split(/\s+/u)
      .slice(1, -1)
      .filter((part) => !part.startsWith("--"));
    for (const source of sources) assert.ok(allowed.has(`!${source}`), `${source} is excluded from Docker`);
  }
});
