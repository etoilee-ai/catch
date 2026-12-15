// Offline ACP v2 peer installed as the fixture's bundled adapter. Record requests before replying.
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";

for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  appendFileSync(
    join(process.env.CODEX_HOME, "maintenance-acp.jsonl"),
    JSON.stringify({ method, session: params?.sessionId }) + "\n",
  );
  if (id === undefined) continue;
  const result =
    method === "initialize"
      ? { protocolVersion: 2, info: { name: "fixture", version: "1" }, capabilities: { session: {} } }
      : method === "session/resume"
        ? {}
        : null;
  const response = result ? { result } : { error: { code: -32601, message: "Unexpected fixture request" } };
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, ...response }) + "\n");
}
