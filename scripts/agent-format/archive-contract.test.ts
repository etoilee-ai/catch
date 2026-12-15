import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import type { SessionStoreEntry } from "@anthropic-ai/claude-agent-sdk";

import { generated, scenarios, session } from "./archive-cases.ts";
import { referenceMessages } from "./claude-reference.ts";

interface Reduced {
  archived: SessionStoreEntry;
  events: { kind: string; text?: string }[];
  original_events: { kind: string; text?: string }[];
}

function assertReaderStrings(original: SessionStoreEntry, retained: SessionStoreEntry): void {
  for (const key of [
    "type",
    "uuid",
    "parentUuid",
    "logicalParentUuid",
    "sessionId",
    "timestamp",
    "cwd",
    "gitBranch",
    "version",
    "agentId",
    "subtype",
    "operation",
    "reason",
    "deliveryId",
    "commandUuid",
  ]) {
    if (typeof original[key] === "string") {
      assert.equal(retained[key], original[key], key);
      assert.equal(typeof retained[key], "string", key);
    }
  }
  const beforeMessage = original.message as Record<string, unknown> | undefined;
  const afterMessage = retained.message as Record<string, unknown> | undefined;
  for (const key of ["id", "role", "stop_reason"]) {
    if (typeof beforeMessage?.[key] === "string") assert.equal(afterMessage?.[key], beforeMessage[key]);
  }
  if (original.type !== "attachment") return;
  const before = original.attachment as Record<string, unknown>;
  const after = retained.attachment as Record<string, unknown>;
  for (const key of [
    "type",
    "source_uuid",
    "delivery_id",
    "commandMode",
    "runId",
    "reminderId",
    "timestamp",
  ]) {
    if (typeof before[key] === "string") assert.equal(after[key], before[key], key);
  }
  const origin = before.origin as Record<string, unknown> | undefined;
  if (typeof origin?.kind === "string") {
    assert.equal((after.origin as Record<string, unknown>).kind, origin.kind);
  }
  if (typeof before.prompt === "string") {
    assert.equal(typeof after.prompt, "string", "SDK scalar queued prompt must stay a string");
    if (origin?.kind !== "human") {
      const marker = JSON.parse(after.prompt as string) as { $stripped: { len: number; xxh3: string } };
      assert.equal(marker.$stripped.len, Buffer.byteLength(before.prompt));
      assert.match(marker.$stripped.xxh3, /^[0-9a-f]{16}$/);
    }
  }
  if (Array.isArray(before.prompt)) {
    assert.ok(Array.isArray(after.prompt), "SDK queued blocks must stay an array");
    assert.deepEqual(
      after.prompt.map((part: { type: unknown }) => part.type),
      before.prompt.map((part: { type: unknown }) => part.type),
    );
  }
}

test("archive-only official replay preserves identities and chain selection", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "catch-archive-contract-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const cases = [...scenarios, ...Array.from({ length: 1000 }, (_, seed) => generated(seed))];
  const source = join(root, "source.jsonl");
  const archive = join(root, "archive.jsonl");
  const originals = cases.flatMap((scenario) => scenario.entries);
  await writeFile(
    source,
    originals.map((record) => JSON.stringify({ agent: "claude-code", record })).join("\n") + "\n",
  );
  const build = spawnSync(
    "cargo",
    ["build", "--locked", "-p", "catch-registry", "--example", "archive_contract", "--message-format=json"],
    { encoding: "utf8", timeout: 240_000 },
  );
  assert.equal(build.status, 0, build.error?.message ?? build.stderr);
  const executable = build.stdout
    .split("\n")
    .filter(Boolean)
    .map(
      (line) =>
        JSON.parse(line) as {
          reason: string;
          target?: { name: string };
          executable?: string;
        },
    )
    .find(
      (message) => message.reason === "compiler-artifact" && message.target?.name === "archive_contract",
    )?.executable;
  assert.ok(executable, "cargo must report the archive bridge executable");
  const reduced = spawnSync(executable, [], {
    input: await readFile(source),
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
    timeout: 30_000,
  });
  assert.equal(reduced.status, 0, reduced.error?.message ?? reduced.stderr);
  await writeFile(archive, reduced.stdout);
  await rm(source);
  await assert.rejects(readFile(source), { code: "ENOENT" });
  const rows = (await readFile(archive, "utf8"))
    .trimEnd()
    .split("\n")
    .map((line) => JSON.parse(line) as Reduced);
  assert.equal(rows.length, originals.length);
  let offset = 0;
  for (const scenario of cases) {
    const archived = rows.slice(offset, offset + scenario.entries.length);
    offset += scenario.entries.length;
    const rawMessages = await referenceMessages(scenario.entries, session);
    const messages = await referenceMessages(
      archived.map((row) => row.archived),
      session,
    );
    assert.deepEqual(
      rawMessages.map((message) => message.uuid),
      scenario.selected,
      `${scenario.name}: raw oracle`,
    );
    assert.deepEqual(
      messages.map((message) => message.uuid),
      scenario.selected,
      `${scenario.name}: archived oracle`,
    );
    const prompts = archived.flatMap((row) => row.events.filter((event) => event.kind === "prompt"));
    assert.equal(
      prompts.length,
      scenario.prompts,
      `${scenario.name}: historical count, not SDK message count`,
    );
    assert.ok(
      prompts.every((prompt) => prompt.text === "same words"),
      scenario.name,
    );
    for (let i = 0; i < archived.length; i++) {
      const original = scenario.entries[i]!;
      const retained = archived[i]!.archived;
      assertReaderStrings(original, retained);
      assert.deepEqual(
        archived[i]!.events,
        archived[i]!.original_events,
        `${scenario.name}: per-record facts`,
      );
      for (const field of ["uuid", "parentUuid", "logicalParentUuid", "compactMetadata"]) {
        assert.deepEqual(retained[field], original[field], `${scenario.name}: ${field}`);
      }
      if (original.type === "attachment") {
        const before = original.attachment as Record<string, unknown>;
        const after = retained.attachment as Record<string, unknown>;
        for (const field of ["source_uuid", "delivery_id", "isMeta", "forwardedIntent"]) {
          assert.deepEqual(after[field], before[field], `${scenario.name}: attachment.${field}`);
        }
        // Unknown metadata strings become markers; the archived oracle above still separates them.
        if (typeof before.futureFlag === "string") {
          assert.ok(
            (after.futureFlag as Record<string, unknown> | undefined)?.$stripped,
            `${scenario.name}: attachment.futureFlag`,
          );
        }
      }
    }
  }
  assert.ok(!reduced.stdout.includes("private tool output"));
  assert.ok(!reduced.stdout.includes("private media bytes"));
  assert.ok(!reduced.stdout.includes("private hook output"));
});
