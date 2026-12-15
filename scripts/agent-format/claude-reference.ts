// Only the SDK's local transcript reader is used. No query(), transport or model is started.
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { getSessionMessages, type SessionStoreEntry } from "@anthropic-ai/claude-agent-sdk";

export async function referenceMessages(entries: SessionStoreEntry[], sessionId: string) {
  const original = structuredClone(entries);
  const messages = await getSessionMessages(sessionId, {
    dir: "/catch-isolated-reference",
    sessionStore: {
      load: async (key) => {
        assert.equal(key.sessionId, sessionId);
        return structuredClone(entries);
      },
      append: async () => {
        throw new Error("the reference reader must not write a session");
      },
    },
  });
  assert.deepEqual(entries, original);
  return messages;
}

async function recordings(directory: string, files: string[] = []): Promise<string[]> {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = resolve(directory, entry.name);
    if (entry.isSymbolicLink()) throw new Error("reference recording contains a link");
    if (entry.isDirectory()) await recordings(path, files);
    else if (entry.isFile() && entry.name.endsWith(".jsonl")) files.push(path);
    if (files.length > 16) throw new Error("too many reference session files");
  }
  return files;
}

function text(message: unknown): string | null {
  const content = (message as { content?: unknown } | null)?.content;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return null;
  const parts = content.flatMap((part: { type?: string; text?: unknown }) =>
    part.type === "text" && typeof part.text === "string" ? [part.text] : [],
  );
  return parts.length === 0 ? null : parts.join("\n");
}

/** A user message of images alone is a prompt without words, which the manifest lists as `null`. */
function imagesAlone(message: unknown) {
  const content = (message as { content?: unknown } | null)?.content;
  return (
    Array.isArray(content) &&
    content.length > 0 &&
    content.every((part: { type?: string }) => part.type === "image")
  );
}

async function texts(entries: SessionStoreEntry[], session: string, role: "user" | "assistant") {
  return (await referenceMessages(entries, session))
    .filter((message) => message.type === role)
    .flatMap((message) =>
      role === "user" && imagesAlone(message.message) ? [null] : (text(message.message) ?? []),
    );
}

/** The independent SDK must agree with the scripted raw recording, before Catch reduces it. */
export async function verifyReference(root: string) {
  const manifest = JSON.parse(await readFile(resolve(root, "manifest.json"), "utf8"))["claude-code"] as {
    session: string;
    prompts: (string | null)[];
    replies: string[];
    beforeCompaction?: { prompts: number; replies: number };
  };
  const files = (await recordings(resolve(root, "claude-code/projects"))).filter(
    (file) => !file.split(sep).includes("subagents"),
  );
  assert.equal(files.length, 1, "the resumed turns must be in one main transcript");
  const raw = await readFile(files[0]!, "utf8");
  assert.ok(Buffer.byteLength(raw) <= 16 * 1024 * 1024, "reference transcript exceeds its size bound");
  const entries = raw
    .trimEnd()
    .split("\n")
    .map((line) => JSON.parse(line) as SessionStoreEntry);
  const compacted = manifest.beforeCompaction;
  // A compaction starts the chain the CLI resumes again, so the official reader shows only what
  // follows it. The file only grows: the records before the boundary are what it read until then.
  const boundary = entries.findIndex(
    (entry) => entry.type === "system" && entry.subtype === "compact_boundary",
  );
  assert.equal(boundary >= 0, compacted !== undefined, "compaction boundary differs from the recording");
  const before = boundary >= 0 ? entries.slice(0, boundary) : entries;
  for (const [role, expected, shown] of [
    ["user", manifest.prompts, compacted?.prompts],
    ["assistant", manifest.replies, compacted?.replies],
  ] as const) {
    const actual = await texts(before, manifest.session, role);
    assert.deepEqual(
      actual,
      expected.slice(0, shown),
      `official SDK ${role} history differs from the recording`,
    );
    if (compacted !== undefined)
      assert.equal(
        (await texts(entries, manifest.session, role)).at(-1),
        expected.at(-1),
        `official SDK ${role} history after the compaction differs from the recording`,
      );
  }
  assert.equal(await readFile(files[0]!, "utf8"), raw);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (!process.argv[2]) throw new Error("usage: claude-reference.ts <isolated-recording-directory>");
  await verifyReference(resolve(process.argv[2]));
  console.warn("Official SDK reference: the resumed turns verified without starting an agent");
}
