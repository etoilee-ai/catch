import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import type { SessionStoreEntry } from "@anthropic-ai/claude-agent-sdk";

import { referenceMessages, verifyReference } from "./claude-reference.ts";

const session = "00000000-0000-4000-8000-000000000001";
const entry = (
  uuid: string,
  parentUuid: string | null,
  type: string,
  content: unknown,
): SessionStoreEntry => ({
  uuid,
  parentUuid,
  sessionId: session,
  type,
  message: { role: type, content },
});

test("the official reader preserves text blocks and selects a rewound branch", async () => {
  const entries = [
    entry("first", null, "user", [{ type: "text", text: " first words " }]),
    entry("abandoned", "first", "assistant", [{ type: "text", text: "abandoned reply" }]),
    entry("current", "first", "assistant", [{ type: "text", text: "current reply" }]),
  ];
  const messages = await referenceMessages(entries, session);
  assert.deepEqual(
    messages.map((message) => message.uuid),
    ["first", "current"],
  );
  assert.deepEqual(messages[0]?.message, entries[0]?.message);
});

test("structural metadata keeps a main chain connected and sidechains stay out", async () => {
  const entries = [
    entry("first", null, "user", "request"),
    { ...entry("metadata", "first", "attachment", null), attachment: { type: "hook_success" } },
    entry("reply", "metadata", "assistant", [{ type: "text", text: "reply" }]),
    { ...entry("child", "reply", "assistant", "sidechain"), isSidechain: true },
  ];
  const messages = await referenceMessages(entries, session);
  assert.deepEqual(
    messages.map((message) => message.uuid),
    ["first", "reply"],
  );
});

test("the reference validates both resumed turns and rejects a missing reply", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "catch-sdk-reference-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const directory = join(root, "claude-code/projects/demo");
  await mkdir(directory, { recursive: true });
  const entries = [
    entry("first", null, "user", "CATCH_FORMAT_FIRST"),
    entry("reply-first", "first", "assistant", [{ type: "text", text: "CATCH_FORMAT_REPLY_FIRST" }]),
    entry("second", "reply-first", "user", "CATCH_FORMAT_SECOND"),
    entry("reply-second", "second", "assistant", [{ type: "text", text: "CATCH_FORMAT_REPLY_SECOND" }]),
  ];
  const raw = entries.map((message) => JSON.stringify(message)).join("\n") + "\n";
  const path = join(directory, `${session}.jsonl`);
  await writeFile(path, raw);
  await writeFile(
    join(root, "manifest.json"),
    JSON.stringify({
      "claude-code": {
        session,
        prompts: ["CATCH_FORMAT_FIRST", "CATCH_FORMAT_SECOND"],
        replies: ["CATCH_FORMAT_REPLY_FIRST", "CATCH_FORMAT_REPLY_SECOND"],
      },
    }),
  );
  await verifyReference(root);
  await writeFile(
    path,
    raw
      .split("\n")
      .filter((line) => !line.includes("CATCH_FORMAT_REPLY_SECOND"))
      .join("\n"),
  );
  await assert.rejects(verifyReference(root), /history differs/);
});

test("queued input and an image alone are prompts in place; a tool's image is not", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "catch-sdk-inputs-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const directory = join(root, "claude-code/projects/demo");
  await mkdir(directory, { recursive: true });
  const image = { type: "image", source: { type: "base64", media_type: "image/png", data: "iVBORw0KGgo=" } };
  const call = (id: string) => [{ type: "tool_use", id, name: "Read", input: { file_path: "/w/a" } }];
  const result = (id: string, content: unknown) => [{ type: "tool_result", tool_use_id: id, content }];
  const entries = [
    entry("busy", null, "user", [{ type: "text", text: "CATCH_FORMAT_BUSY" }]),
    entry("call-busy", "busy", "assistant", call("t1")),
    entry("result-busy", "call-busy", "user", result("t1", "text")),
    {
      ...entry("queued", "result-busy", "attachment", null),
      attachment: {
        type: "queued_command",
        commandMode: "prompt",
        origin: { kind: "human" },
        prompt: [{ type: "text", text: "CATCH_FORMAT_QUEUED" }],
      },
    },
    entry("reply-queued", "queued", "assistant", [{ type: "text", text: "CATCH_FORMAT_REPLY_QUEUED" }]),
    entry("image", "reply-queued", "user", [image]),
    entry("call-image", "image", "assistant", call("t2")),
    entry("result-image", "call-image", "user", result("t2", [image])),
    entry("reply-image", "result-image", "assistant", [{ type: "text", text: "CATCH_FORMAT_REPLY_IMAGE" }]),
  ];
  await writeFile(
    join(directory, `${session}.jsonl`),
    entries.map((message) => JSON.stringify(message)).join("\n") + "\n",
  );
  const manifest = (prompts: (string | null)[]) =>
    writeFile(
      join(root, "manifest.json"),
      JSON.stringify({
        "claude-code": {
          session,
          prompts,
          replies: ["CATCH_FORMAT_REPLY_QUEUED", "CATCH_FORMAT_REPLY_IMAGE"],
        },
      }),
    );
  await manifest(["CATCH_FORMAT_BUSY", "CATCH_FORMAT_QUEUED", null]);
  await verifyReference(root);
  await manifest(["CATCH_FORMAT_BUSY", "CATCH_FORMAT_QUEUED"]);
  await assert.rejects(verifyReference(root), /user history differs/);
});

test("after a compaction the reference checks the turns before it and the resumed last turn", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "catch-sdk-compaction-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const directory = join(root, "claude-code/projects/demo");
  await mkdir(join(directory, session, "subagents"), { recursive: true });
  const entries = [
    entry("first", null, "user", "CATCH_FORMAT_FIRST"),
    entry("reply-first", "first", "assistant", [{ type: "text", text: "CATCH_FORMAT_REPLY_FIRST" }]),
    { uuid: "boundary", parentUuid: null, sessionId: session, type: "system", subtype: "compact_boundary" },
    { ...entry("summary", "boundary", "user", "summary of the turns before"), isCompactSummary: true },
    entry("last", "summary", "user", "CATCH_FORMAT_LAST"),
    entry("reply-last", "last", "assistant", [{ type: "text", text: "CATCH_FORMAT_REPLY_LAST" }]),
  ];
  const raw = entries.map((message) => JSON.stringify(message)).join("\n") + "\n";
  const path = join(directory, `${session}.jsonl`);
  await writeFile(path, raw);
  // The official reader takes a session's main transcript; a sub-agent's file is not one.
  await writeFile(join(directory, session, "subagents/agent-a1.jsonl"), raw);
  await writeFile(
    join(root, "manifest.json"),
    JSON.stringify({
      "claude-code": {
        session,
        prompts: ["CATCH_FORMAT_FIRST", "/compact", "CATCH_FORMAT_LAST"],
        replies: ["CATCH_FORMAT_REPLY_FIRST", "CATCH_FORMAT_REPLY_LAST"],
        beforeCompaction: { prompts: 1, replies: 1 },
      },
    }),
  );
  await verifyReference(root);
  await writeFile(
    path,
    raw
      .split("\n")
      .filter((line) => !line.includes("CATCH_FORMAT_REPLY_LAST"))
      .join("\n"),
  );
  await assert.rejects(verifyReference(root), /after the compaction differs/);
});
