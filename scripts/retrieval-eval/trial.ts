import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import {
  readSync,
  closeSync,
  cpSync,
  mkdirSync,
  openSync,
  readFileSync,
  writeFileSync,
  existsSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { codexProfile } from "./codex-profile.ts";
import { copyDatabase, copyStore, root, fixtures } from "./snapshot.ts";
import type { Group } from "./agent-score.ts";
import type { Agent } from "./protocol.ts";
import type { executable } from "./codex-attempts.ts";

type Tool = ReturnType<typeof executable>;
export type Inputs = { data: string; schema: string; binary: Tool; rg: Tool; library: string; skill: string };
const databases = ["index.db", "archive.db"];

export function prepare(dir: string, group: Group, agent: Agent, inputs: Inputs) {
  const [work, home, tmp, data, bin] = ["work", "home", "tmp", "data", "bin"].map((x) => join(dir, x));
  for (const path of [work, home, tmp, data, bin, join(home, ".codex"), join(home, ".claude")])
    mkdirSync(path);
  const vars = {
    HOME: home,
    USERPROFILE: home,
    TMPDIR: tmp,
    PATH: bin + ":/usr/bin:/bin:/usr/sbin:/sbin",
    CATCH_DATA_DIR: data,
    CODEX_HOME: join(home, ".codex"),
    CLAUDE_CONFIG_DIR: join(home, ".claude"),
    LC_ALL: "en_US.UTF-8",
  };
  inputs.rg.install(join(bin, "rg"));
  const guarded: string[] = [];
  const cli = join(bin, "catch");
  if (group === "A") {
    const copies = join(work, "catch-data");
    mkdirSync(copies);
    for (const name of databases) {
      const file = join(copies, name);
      copyDatabase(join(inputs.data, name), file, "read-only");
      guarded.push(file);
    }
    writeFileSync(join(work, "CATCH_DATA.md"), inputs.schema);
  } else if (group === "D") {
    cpSync(inputs.library, join(work, "library"), { recursive: true });
  } else {
    copyStore(inputs.data, data, "read-only");
    inputs.binary.install(cli);
    guarded.push(...databases.map((f) => join(data, f)), join(data, "settings.db"));
  }
  const skill = join(
    group === "C1" ? work : agent === "claude" ? vars.CLAUDE_CONFIG_DIR : vars.CODEX_HOME,
    "skills",
    "catch",
  );
  if (group === "C1" || group === "C2") {
    mkdirSync(skill, { recursive: true });
    writeFileSync(
      join(skill, "SKILL.md"),
      inputs.skill.replaceAll("{{command}}", "catch").replaceAll("{{path}}", cli),
    );
  }
  const settings = join(dir, "settings.json");
  const filesystem = {
    denyRead: [homedir(), root, join(dir, "..")],
    allowRead: [dir],
    allowWrite: [tmp],
    denyWrite: [work, data, bin],
  };
  const sandbox = {
    enabled: true,
    failIfUnavailable: true,
    allowUnsandboxedCommands: false,
    autoAllowBashIfSandboxed: true,
    filesystem,
  };
  writeFileSync(
    settings,
    JSON.stringify({ sandbox, permissions: { blockReadsOutsideWorkingDirectories: true } }),
  );
  const probe = group === "A" ? join(work, "CATCH_DATA.md") : group === "D" ? join(work, "library") : cli;
  assert(existsSync(probe));
  assert.equal(existsSync(cli), group !== "A" && group !== "D");
  assert.equal(existsSync(join(skill, "SKILL.md")), group === "C1" || group === "C2");
  if (existsSync(cli)) {
    const output = spawnSync(cli, ["--json", "search", "a"], { cwd: work, env: vars, encoding: "utf8" });
    assert(output.status === 0 || output.status === 1, output.stderr);
    assert(Array.isArray(JSON.parse(output.stdout).hits));
  }
  return { dir, work, vars, guarded, settings, probe, skillPath: join(skill, "SKILL.md") };
}

// npm shims need Node before the client starts. Keep the shell's PATH restricted to trial tools.
export function clientCommand(file: string) {
  const fd = openSync(file, "r");
  try {
    const bytes = Buffer.alloc(256);
    const count = readSync(fd, bytes);
    if (/^#![ \t]*\/usr\/bin\/env[ \t]+node[ \t]*\r?\n/.test(bytes.toString("utf8", 0, count)))
      return { program: process.execPath, prefix: [file] };
    return { program: file, prefix: [] };
  } finally {
    closeSync(fd);
  }
}
type Client = ReturnType<typeof clientCommand>;
type Setup = ReturnType<typeof prepare>;
export function launch(agent: Agent, setup: Setup, command: Client, model: string, budget: number) {
  const { vars, dir, work, settings, probe } = setup;
  const env: NodeJS.ProcessEnv = { ...vars };
  for (const key of ["HTTPS_PROXY", "HTTP_PROXY", "NO_PROXY", "SSL_CERT_FILE", "NODE_EXTRA_CA_CERTS"])
    if (process.env[key]) env[key] = process.env[key];
  if (agent === "codex") {
    const { profile, args } = codexProfile(dir, work, vars, model);
    execFileSync(
      command.program,
      [
        ...command.prefix,
        "sandbox",
        "-P",
        "eval",
        "-C",
        work,
        ...profile,
        "--",
        "/bin/sh",
        "-c",
        'test -r "$1" && ! /bin/cat "$2" >/dev/null 2>&1 && ! touch "$3"/write-probe 2>/dev/null',
        "sh",
        probe,
        join(fixtures, "pilot.json"),
        work,
      ],
      { cwd: work, env },
    );
    assert(process.env.CODEX_API_KEY, "Isolated Codex runs require CODEX_API_KEY");
    env.CODEX_API_KEY = process.env.CODEX_API_KEY;
    return { args, env };
  }
  for (const key of ["ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN"])
    if (process.env[key]) env[key] = process.env[key];
  const tools = "Bash,Read,Grep,Glob,Skill";
  const args = [
    "-p",
    "--output-format",
    "stream-json",
    "--verbose",
    "--model",
    model,
    "--max-budget-usd",
    String(budget),
    "--no-session-persistence",
    "--strict-mcp-config",
    "--tools",
    tools,
    "--allowedTools",
    tools,
    "--settings",
    settings,
  ];
  return { args, env };
}

export async function execute(
  command: Client,
  setup: Setup,
  invocation: ReturnType<typeof launch>,
  file: string,
  text: string,
  seconds: number,
) {
  const stdout = openSync(file, "wx");
  const stderr = openSync(file + ".log", "wx");
  const start = performance.now();
  try {
    const child = spawn(command.program, [...command.prefix, ...invocation.args], {
      cwd: setup.work,
      env: invocation.env,
      stdio: ["pipe", stdout, stderr],
      timeout: seconds * 1000,
      killSignal: "SIGKILL",
    });
    await new Promise<void>((resolve, reject) => {
      child.once("error", reject);
      child.once("close", (code, signal) =>
        code === 0
          ? resolve()
          : reject(Error("Incomplete trial (" + (signal ?? code) + "). See " + file + ".log")),
      );
      child.stdin!.on("error", reject);
      child.stdin!.end(text);
    });
    return Math.round(performance.now() - start);
  } finally {
    closeSync(stdout);
    closeSync(stderr);
  }
}

export function skillTemplate() {
  return readFileSync(join(root, "scripts/retrieval-eval/cli-skill.md"), "utf8");
}
