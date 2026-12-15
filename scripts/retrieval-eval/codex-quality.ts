import { codexProfile } from "./codex-profile.ts";
// The historical Markdown and CLI comparison. A preflight runs no model and never passes the gold file to a model.
import { spawnSync, spawn, execFileSync } from "node:child_process";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync as read,
  writeFileSync as write,
  cpSync,
  openSync,
  closeSync,
  realpathSync,
  readdirSync,
  rmSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import assert from "node:assert/strict";
import { frozenTasks, experiment, digest, taskFile, quality } from "./quality60.ts";
import { executable, attempt, checkSetup, fingerprints } from "./codex-attempts.ts";
import { decode } from "./markdown.ts";
import { root, copyStore } from "./snapshot.ts";
import { review } from "./codex-review.ts";
import type { Question } from "./quality60.ts";
import { prompt } from "./agent-prompt.ts";

const [mode, option, resume] = process.argv.slice(2);
assert(
  (process.argv.length === 3 && (mode === "--preflight" || mode === "--run-paid")) ||
    (process.argv.length === 5 &&
      mode === "--run-paid" &&
      option === "--resume" &&
      /^quality60-[a-zA-Z0-9]{6}$/.test(resume)),
  "Use --preflight for offline checks. --run-paid [--resume quality60-XXXXXX] sends SWE-chat excerpts to Codex for up to 120 paid trials.",
);
const tasks = frozenTasks();
function reopen(name: string) {
  const dir = join(root, "target", name);
  const library = join(dir, "library");
  const files = new Map<string, { agent: string; session_id: string }>();
  for (const file of readdirSync(library)) {
    if (file === "README.md") continue;
    const { agent, id } = decode(read(join(library, file), "utf8"));
    files.set(file, { agent, session_id: id });
  }
  return { dir, library, files, binary: join(dir, "catch"), snapshot: { data: join(dir, "data") } };
}
const { dir: base, binary, snapshot, library, files } = resume ? reopen(resume) : experiment("quality60");
const out = join(base, "runs");
if (!resume) mkdirSync(out);
console.error(out);
const paths = new Map([...files].map(([file, s]) => [s.agent + "/" + s.session_id, join(library, file)]));
const which = (name: string) => execFileSync("which", [name], { encoding: "utf8" }).trim();
const cli = which("codex");
const ripgrep = executable(which("rg"));
const catchTool = executable(binary);
const meta = {
  model: "gpt-6.2-sol",
  effort: "low",
  codex: execFileSync(cli, ["--version"], { encoding: "utf8" }).trim(),
  binary: catchTool.hash,
  ripgrep: ripgrep.hash,
  mode,
  inputs: fingerprints(snapshot.data, library),
  prompts: digest(
    Buffer.from(JSON.stringify(tasks.map((t) => [prompt("B", t, true), prompt("D", t, true)]))),
  ),
  frozen: read(join(quality, "frozen.sha256"), "utf8"),
};
checkSetup(out, meta, Boolean(resume));
type Arm = "B" | "D";
function setup(dir: string, group: Arm) {
  const work = join(dir, "work"),
    bin = join(dir, "bin"),
    data = join(dir, "data"),
    home = join(dir, "home");
  for (const p of [work, bin, home, join(home, ".codex")]) mkdirSync(p);
  ripgrep.install(join(bin, "rg"));
  if (group === "B") {
    mkdirSync(data);
    copyStore(snapshot.data, data, "read-only");
    catchTool.install(join(bin, "catch"));
  } else cpSync(library, join(work, "library"), { recursive: true });
  const vars = {
    HOME: home,
    USERPROFILE: home,
    PATH: bin + ":/usr/bin:/bin:/usr/sbin:/sbin",
    CATCH_DATA_DIR: data,
    CODEX_HOME: join(home, ".codex"),
    CLAUDE_CONFIG_DIR: join(home, ".claude"),
    LC_ALL: "en_US.UTF-8",
  };
  const { profile, args } = codexProfile(dir, work, vars, meta.model);
  const known = tasks[0].evidence[0][0];
  const witness = join(work, "scope-check");
  write(witness, "ok\n");
  const check = spawnSync(
    cli,
    [
      "sandbox",
      "-P",
      "eval",
      "-C",
      work,
      ...profile,
      "--",
      "/bin/sh",
      "-c",
      '/bin/cat "$1" && if /bin/cat "$2" >/dev/null 2>&1; then exit 9; fi; shift 2; exec "$@"',
      "sh",
      witness,
      taskFile,
      ...(group === "B"
        ? [join(bin, "catch"), "--json", "messages", known.agent, known.session]
        : ["/bin/cat", join(work, "library/README.md")]),
    ],
    { cwd: work, env: { ...process.env, ...vars }, encoding: "utf8", maxBuffer: 128 * 1024 * 1024 },
  );
  if (check.status !== 0 || !check.stdout.startsWith("ok\n"))
    throw Error("Isolation preflight: " + check.status + " " + check.stderr.slice(0, 1000));
  const output = check.stdout.slice(3);
  if (group === "B") {
    const conversation = JSON.parse(output);
    assert(
      conversation.agent === known.agent &&
        conversation.session_id === known.session &&
        conversation.messages[known.message - 1]?.text.includes(known.quote),
      "CLI cannot read the expected evidence",
    );
  } else assert(output.includes(known.session), "Missing conversation in Markdown directory");
  rmSync(witness);
  return { args, work };
}

async function trial(task: Question, group: Arm) {
  const label = task.id + "-" + group;
  const pending = attempt(out, label);
  if (!pending) return;
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "catch-codex-")));
  try {
    const { args, work } = setup(dir, group);
    if (mode === "--preflight") return;
    const { file } = pending;
    const stdout = openSync(file, "wx"),
      stderr = openSync(file + ".log", "wx");
    const start = performance.now();
    try {
      const child = spawn(cli, args, { cwd: work, stdio: ["pipe", stdout, stderr], timeout: 300000 });
      const code = await new Promise((resolve, reject) => {
        child.once("error", reject);
        child.once("close", resolve);
        child.stdin!.on("error", reject);
        child.stdin!.end(prompt(group, task, true));
      });
      assert.equal(code, 0, label + " failed. Inspect the local log before retrying.");
    } finally {
      closeSync(stdout);
      closeSync(stderr);
    }
    const result = review(file, task, group, Math.round(performance.now() - start), paths);
    pending.finish(result);
    console.error(label);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

let next = 0;
const failures: string[] = [];
async function pairs() {
  while (next < tasks.length && failures.length < 4) {
    const i = next++;
    const arms: Arm[] = i % 2 ? ["D", "B"] : ["B", "D"];
    const results = await Promise.allSettled(arms.map((group) => trial(tasks[i], group)));
    for (const [index, result] of results.entries())
      if (result.status === "rejected") {
        failures.push(tasks[i].id + "-" + arms[index]);
        console.error(result.reason);
      }
  }
}
if (mode === "--preflight") {
  await trial(tasks[0], "B");
  await trial(tasks[0], "D");
  console.error("Both preflights passed. No model was run.");
} else {
  console.error("Starting outstanding paid Codex trials using the pinned SWE-chat sample.");
  await Promise.all(Array.from({ length: 4 }, pairs));
}
assert.deepEqual(fingerprints(snapshot.data, library), meta.inputs, "Snapshot changed");
assert.equal(failures.length, 0, "Incomplete trials: " + failures.join(", "));
