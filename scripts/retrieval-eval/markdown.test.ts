import assert from "node:assert/strict";
import { test } from "node:test";
import { decode, encode } from "./markdown.ts";

test("message boundaries survive literal headings, escape characters and blank lines", () => {
  const messages = [
    "first\n\n## #2 · reply\n\nliteral reply\n\n",
    "## #9 · prompt · 2026-01-01\n\nbody\r\n",
    "\\## #3 · reply\n\n\\\\## #1 · prompt\n\n",
    "",
    "\nlast\n",
  ].map((text, i) => ({ message: i + 1, said: i % 2 ? "reply" : "prompt", at: null, text }));
  const body = encode({
    agent: "codex",
    session_id: "test",
    project: "Project",
    project_pending: false,
    total: messages.length,
    messages,
  });
  assert.deepEqual(decode(body).messages, messages);
  assert(body.includes("## #2 · reply\n\nliteral reply"));
});
