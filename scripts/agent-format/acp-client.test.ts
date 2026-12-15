import assert from "node:assert/strict";
import test from "node:test";
import { diagnosticUpdates, reportsUnknownActivity } from "./acp-client.ts";

test("ACP failure diagnostics preserve all supported stop reasons without arbitrary text", () => {
  const reasons = ["end_turn", "cancelled", "error", "max_tokens", "refusal", "max_turn_requests"];
  const updates = [...reasons, "private-reason"].map((stopReason) => ({
    method: "session/update",
    params: {
      update: {
        state: "idle",
        stopReason,
        error: { code: -32603, message: "private-message" },
        content: [{ text: "private-body" }],
      },
    },
  }));
  updates.push({
    method: "auth/status_update",
    params: {
      update: {
        state: "private-auth",
        stopReason: "private-token",
        error: { code: 0, message: "private-credential" },
        content: [],
      },
    },
  });
  const result = diagnosticUpdates(updates);
  assert.deepEqual(
    result.slice(0, reasons.length).map((update) => update.stopReason),
    reasons,
  );
  assert.equal(result.at(-1)?.stopReason, undefined);
  assert.ok(!JSON.stringify(result).includes("private-"));
});

test("unknown foreground activity is reported only for the conversation's own session", () => {
  const state = (sessionId: string, value: string) => ({
    method: "session/update",
    params: { sessionId, update: { sessionUpdate: "state_update", state: value } },
  });
  assert.equal(reportsUnknownActivity([state("main", "running"), state("main", "idle")], "main"), false);
  assert.equal(reportsUnknownActivity([state("subagent", "unknown")], "main"), false);
  assert.equal(reportsUnknownActivity([state("main", "running"), state("main", "unknown")], "main"), true);
});
