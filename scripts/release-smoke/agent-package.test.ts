import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { exerciseAgents } from "./agent-package.ts";

test("the CLI protocol peer refuses a turn instead of simulating model work", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "catch-cli-peer-")));
  try {
    const result = spawnSync(
      process.execPath,
      [fileURLToPath(new URL("./codex-cli.cjs", import.meta.url)), "app-server"],
      {
        env: { CATCH_SMOKE_CLI_TRACE: join(root, "trace") },
        input: JSON.stringify({ id: 1, method: "turn/start", params: {} }) + "\n",
        encoding: "utf8",
        timeout: 2_000,
      },
    );
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Unexpected smoke CLI method: turn\/start/u);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test(
  "both packaged adapters initialize with an isolated CLI protocol peer",
  {
    skip: !process.env.CATCH_SMOKE_AGENTS
      ? "set CATCH_SMOKE_AGENTS to run the native adapter integration"
      : false,
  },
  async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "catch-packaged-agents-")));
    try {
      await exerciseAgents(process.env.CATCH_SMOKE_AGENTS!, root);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);
