// The command an installed app carries reads the archive that app wrote (ADR-0015 §7).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { cliCommand, shipsCli } from "../cli-command.ts";
import type { Fixture } from "./fixtures.ts";
import type { Channel } from "./package.ts";

/**
 * `bin` must hold only this channel's command. Stable carries none yet.
 * The command must report its app's version and find each
 * conversation the app imported from `fixture` into the data `environment` names. Returns its path.
 */
export function exerciseCli(
  bin: string,
  channel: Channel,
  version: string,
  fixture: Fixture,
  environment: NodeJS.ProcessEnv,
) {
  if (process.platform === "darwin") {
    const helper = join(bin, "..", "background", "catch-background-sync");
    assert.equal(
      statSync(helper).mode & 0o777,
      0o755,
      "The private collector must be executable in every macOS channel",
    );
    execFileSync("/usr/bin/codesign", ["--verify", "--strict", helper], { stdio: "pipe" });
    const identity = execFileSync(helper, ["--version"], { encoding: "utf8" }).trim();
    const identifier = channel === "stable" ? "ai.etoilee.catch" : `ai.etoilee.catch.${channel}`;
    assert.equal(identity, `catch-background-sync ${identifier} ${version}`);
  }
  const name = cliCommand(channel) + (process.platform === "win32" ? ".exe" : "");
  const staged = existsSync(bin) ? readdirSync(bin).filter((entry) => entry !== ".gitkeep") : [];
  assert.deepEqual(staged, shipsCli(channel) ? [name] : [], "The package carries another channel's CLI");
  if (!shipsCli(channel)) return undefined;
  const cli = join(bin, name);
  // Windows has no execute bit; on macOS every account must be able to run the installed command.
  if (process.platform !== "win32")
    assert.equal(statSync(cli).mode & 0o777, 0o755, "Every account must be able to run the CLI");
  const run = (args: string[]) =>
    execFileSync(cli, args, {
      cwd: fixture.project,
      env: environment,
      encoding: "utf8",
      timeout: 60_000,
      stdio: ["ignore", "pipe", "pipe"],
    });
  assert.equal(run(["--version"]).trim(), `${cliCommand(channel)} ${version}`);
  for (const session of fixture.sessions)
    assert.ok(
      run(["search", session.prompt]).includes(session.id),
      `The CLI found no ${session.agent} conversation the app imported`,
    );
  return cli;
}
