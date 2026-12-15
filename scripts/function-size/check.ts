// Holds each TypeScript function outside tests to 150 lines, blank lines and comments not counted.
// oxlint's own overrides apply per file, which would let every function in a file with one long
// function grow as long; so the longer functions are listed by name in exceptions.json, each at its
// current length, and an entry may only shrink until the function is split. oxlintrc.json reports
// from 136 lines, so the same run also names functions close to the limit in files the change
// touches: they are split before they cross it instead of after a failed check.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

type Exceptions = Record<string, Record<string, number>>;
type Diagnostic = { message: string; filename: string; labels: { span: { line: number } }[] };

const here = (name: string) => fileURLToPath(new URL(name, import.meta.url));
const root = here("../..");
const EXCEPTIONS = "scripts/function-size/exceptions.json";
const LIMIT = 150;
const exceptions: Exceptions = JSON.parse(readFileSync(here("exceptions.json"), "utf8"));

function baseCommit(): string | undefined {
  const chosen = process.env.BASE_REF;
  const ref = chosen ?? "origin/main";
  if (!ref) return undefined;
  try {
    const args =
      chosen === undefined
        ? ["merge-base", "HEAD", "origin/main"]
        : ["rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`];
    return execFileSync("git", args, {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch (error) {
    // A local checkout without an upstream still checks the current function sizes.
    if (chosen === undefined) return undefined;
    throw new Error(`Could not resolve the function-size base ${ref}`, { cause: error });
  }
}

const commit = baseCommit();
const base: Exceptions | undefined =
  commit === undefined
    ? undefined
    : JSON.parse(execFileSync("git", ["show", `${commit}:${EXCEPTIONS}`], { cwd: root, encoding: "utf8" }));

/** Files changed against the base or HEAD, including untracked ones; none outside a repository. */
function changedFiles(): Set<string> {
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })
      .split("\0")
      .filter(Boolean);
  try {
    return new Set([
      ...git("diff", "--name-only", "-z", "--diff-filter=d", commit ?? "HEAD"),
      ...git("ls-files", "-z", "--others", "--exclude-standard"),
    ]);
  } catch {
    return new Set();
  }
}
const changed = changedFiles();

const ignored = [
  "**/tests/**",
  "**/*.test.*",
  "**/dist*/**",
  // Agents' and projects' files recorded as test data.
  "fixtures/**",
  "packages/bindings/src/index.ts",
];
// Run oxlint's own entry with this Node: on Windows `pnpm` and `oxlint` are `.cmd` shims, which
// execFileSync cannot start without a shell.
const oxlintPackage = createRequire(import.meta.url).resolve("oxlint/package.json");
const { bin } = JSON.parse(readFileSync(oxlintPackage, "utf8")) as { bin: { oxlint: string } };
const args = [join(dirname(oxlintPackage), bin.oxlint), "-c", here("oxlintrc.json"), "--format", "json"];
for (const pattern of ignored) args.push("--ignore-pattern", pattern);
let output: string;
try {
  output = execFileSync(process.execPath, [...args, "."], {
    // Paths in the report and in exceptions.json are relative to the repository root.
    cwd: root,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
} catch (error) {
  // oxlint exits non-zero when it reports anything; its JSON report is still on stdout.
  output = (error as { stdout?: string }).stdout ?? "";
  if (!output) throw error;
}
const { diagnostics } = JSON.parse(output) as { diagnostics: Diagnostic[] };

const problems: string[] = [];
const near: string[] = [];
const seen = new Set<string>();
for (const diagnostic of diagnostics) {
  // Windows reports paths with backslashes; exceptions.json names them with slashes.
  const file = diagnostic.filename.replaceAll("\\", "/");
  const found = /(?:`(.+)` )?has too many lines \((\d+)\)/.exec(diagnostic.message);
  const where = `${file}:${diagnostic.labels[0]?.span.line ?? 0}`;
  const [, name, length] = found ?? [];
  if (found && Number(length) <= LIMIT) {
    if (changed.has(file) && (name === undefined || exceptions[file]?.[name] === undefined))
      near.push(`${where}: ${name ? `\`${name}\`` : "a function"} has ${length} of ${LIMIT} lines`);
    continue;
  }
  if (name === undefined) {
    problems.push(
      `${where}: a function has ${length ?? "too many"} lines; split it to ${LIMIT} or fewer: an unnamed function cannot be an exception.`,
    );
    continue;
  }
  const allowed = exceptions[file]?.[name];
  seen.add(`${file}\0${name}`);
  if (allowed === undefined) {
    problems.push(`${where}: \`${name}\` has ${length} lines; split it to ${LIMIT} or fewer.`);
  } else if (Number(length) > allowed) {
    problems.push(`${where}: \`${name}\` grew to ${length} lines; its exception is ${allowed}. Split it.`);
  } else if (Number(length) < allowed) {
    problems.push(`${where}: \`${name}\` is now ${length} lines; lower its entry in ${EXCEPTIONS}.`);
  }
}
for (const [file, functions] of Object.entries(exceptions)) {
  for (const [name, allowed] of Object.entries(functions)) {
    if (!seen.has(`${file}\0${name}`)) {
      problems.push(
        `${file}: \`${name}\` is within ${LIMIT} lines or gone; remove its entry in ${EXCEPTIONS}.`,
      );
    }
    if (base === undefined) continue;
    const earlier = base[file]?.[name];
    if (earlier === undefined) {
      problems.push(
        `${file}: \`${name}\` adds a function size exception. Split it to ${LIMIT} lines or fewer.`,
      );
    } else if (allowed > earlier) {
      problems.push(
        `${file}: \`${name}\` grows its exception from ${earlier} to ${allowed} against the base.`,
      );
    }
  }
}
if (near.length > 0)
  console.warn(`Near the function size limit; split before adding to them:\n${near.join("\n")}`);
if (problems.length > 0) {
  console.error(`Function size (docs/ARCHITECTURE.md#file-length):\n${problems.join("\n")}`);
  process.exit(1);
}
