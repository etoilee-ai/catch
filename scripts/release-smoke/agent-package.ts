import assert from "node:assert/strict";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { agentEnvironment, initializeAgent } from "./agents.ts";

/** Supply only app-server initialization; the runner's installed CLIs are never used. */
function codexCli(home: string) {
  const script = fileURLToPath(new URL("./codex-cli.cjs", import.meta.url));
  const windows = process.platform === "win32";
  const cli = join(home, windows ? "codex.cmd" : "codex");
  const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
  writeFileSync(
    cli,
    windows
      ? `@echo off\r\n"${process.execPath}" "${script}" %*\r\n`
      : `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(script)} "$@"\n`,
  );
  if (!windows) chmodSync(cli, 0o755);
  return cli;
}

/** Run both bundled launch shapes on installed bytes, without credentials. */
export async function exerciseAgents(agents: string, root: string) {
  agents = resolve(agents);
  const suffix = process.platform === "win32" ? ".exe" : "";
  for (const agent of ["claude", "codex"] as const) {
    const home = join(root, agent);
    mkdirSync(home, { recursive: true });
    const env = agentEnvironment(home);
    const trace = join(home, "cli-methods.txt");
    if (agent === "codex") {
      env.CODEX_PATH = codexCli(home);
      env.CATCH_SMOKE_CLI_TRACE = trace;
    }
    await initializeAgent(
      join(agents, agent === "claude" ? `claude-agent-acp${suffix}` : `codex-node${suffix}`),
      agent === "claude" ? [] : [join(agents, "codex-acp.mjs")],
      home,
      env,
    );
    if (agent === "codex")
      assert.ok(
        readFileSync(trace, "utf8").split("\n").includes("initialize"),
        "The packaged Codex adapter must initialize its CLI app-server",
      );
  }
}
