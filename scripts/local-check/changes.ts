import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

function git(...args: string[]) {
  return execFileSync("git", args, { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 });
}

function commit(ref: string) {
  return git("rev-parse", "--verify", "--end-of-options", ref + "^{commit}").trim();
}

// A receipt only narrows local feedback. CI always evaluates the entire PR.
const receipt = join("target", "local-check.json");

function previous(key: string, head: string): string | undefined {
  try {
    const saved = JSON.parse(readFileSync(receipt, "utf8"));
    if (saved.key !== key || !/^[0-9a-f]{40,64}$/.test(saved.head)) return;
    const args = ["merge-base", "--is-ancestor", saved.head, head];
    if (spawnSync("git", args, { stdio: "ignore" }).status === 0) return saved.head;
  } catch {
    // A clean build or interrupted write simply starts from the branch point.
  }
}

function clean() {
  return !git("status", "--porcelain=v1", "-z", "--untracked-files=normal");
}

export function changedPaths(start: string, head?: string) {
  if (head) {
    return git("diff", "--no-renames", "--name-only", "-z", start, head, "--").split("\0").filter(Boolean);
  }
  const paths = new Set([
    ...git("diff", "--no-renames", "--name-only", "-z", start, "--").split("\0"),
    ...git("ls-files", "--others", "--exclude-standard", "-z").split("\0"),
  ]);
  paths.delete("");
  return [...paths];
}

export function changes(ref: string, full: boolean, tools: string) {
  const base = commit(ref);
  const head = commit("HEAD");
  const fork = git("merge-base", base, head).trim();
  const key = JSON.stringify([base, fork, process.version, process.platform, process.arch, tools]);
  const start = (!full && previous(key, head)) || fork;
  const pristine = clean();
  return {
    base,
    start,
    head,
    paths: changedPaths(start, pristine ? head : undefined),
    begin() {
      // A failed or interrupted forced rerun must not leave an earlier pass for this commit.
      if (full && pristine) rmSync(receipt, { force: true });
    },
    record() {
      if (!pristine || !clean() || commit("HEAD") !== head || commit(ref) !== base) {
        return false;
      }
      mkdirSync("target", { recursive: true });
      writeFileSync(receipt, JSON.stringify({ key, head }));
      return true;
    },
  };
}
