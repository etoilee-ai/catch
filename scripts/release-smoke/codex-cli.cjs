// A test-only app-server peer for packaged adapter initialization. No sessions or model work.
const assert = require("node:assert/strict");
const { appendFileSync } = require("node:fs");
const { createInterface } = require("node:readline");

assert.equal(process.argv[2], "app-server");
const responses = {
  initialize: { userAgent: "catch-package-smoke", codexHome: process.env.CODEX_HOME },
  "experimentalFeature/list": { data: [], nextCursor: null },
  "config/read": { config: {}, origins: {}, layers: [] },
  "account/read": { account: null, requiresOpenaiAuth: true },
};
createInterface({ input: process.stdin }).on("line", (line) => {
  const request = JSON.parse(line);
  appendFileSync(process.env.CATCH_SMOKE_CLI_TRACE, `${request.method}\n`);
  if (request.method === "initialized" && request.id === undefined) return;
  assert.ok(Object.hasOwn(responses, request.method), `Unexpected smoke CLI method: ${request.method}`);
  process.stdout.write(JSON.stringify({ id: request.id, result: responses[request.method] }) + "\n");
});
