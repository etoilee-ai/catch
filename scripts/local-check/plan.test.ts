import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { changes, changedPaths } from "./changes.ts";
import { plan } from "./plan.ts";

const css = "apps/desktop/ui/src/features/onboarding/Onboarding.css";
const store = "crates/store/src/db.rs";
const metadata = () => [
  { name: "shell", manifest_path: "apps/shell/Cargo.toml", dependencies: [{ name: "engine" }] },
  { name: "engine", manifest_path: "crates/engine/Cargo.toml", dependencies: [{ name: "store" }] },
  { name: "store", manifest_path: "crates/store/Cargo.toml", dependencies: [] },
  { name: "other", manifest_path: "crates/other/Cargo.toml", dependencies: [] },
];

test("CSS keeps style checks and a build without workspace Clippy, nextest or all UI tests", () => {
  const commands = plan([css], "origin/main");
  assert.ok(
    commands.some((args) => args.includes("@catch/desktop-ui") && args.includes("tests/tokens.test.ts")),
  );
  assert.ok(commands.some((args) => args.includes("build")));
  assert.ok(commands.filter((args) => args[0] === "cargo").every((args) => args.includes("--only")));
  assert.ok(!commands.some((args) => args.includes("@catch/desktop-ui") && args.includes("check")));
});

test("mixed changes include UI and transitive Rust consumers in either dependency order", () => {
  const commands = plan([store, "apps/desktop/ui/src/App.tsx"], "base", false, metadata);
  assert.ok(commands.some((args) => args.includes("@catch/desktop-ui") && args.includes("check")));
  assert.ok(commands[0].includes("migrations") && commands[0].includes("parse-versions"));
  for (const tool of ["clippy", "nextest"]) {
    const args = commands.find((command) => command.includes(tool));
    assert.deepEqual(
      args?.filter((_, i) => args[i - 1] === "-p"),
      ["engine", "shell", "store"],
    );
  }
});

test("unknown inputs, migration, domain, IPC and explicit full checks keep the base", () => {
  for (const path of [
    "unknown",
    "Cargo.lock",
    "crates/store/migrations/001.sql",
    "crates/domain/src/lib.rs",
    "apps/desktop/ui/src/api/shell.ts",
    "crates/unmapped/src/lib.rs",
    "fixtures/example.md",
  ]) {
    assert.deepEqual(plan([path], "base", false, metadata)[0], ["cargo", "xtask", "check", "--base", "base"]);
  }
  assert.deepEqual(plan([], "base", true)[0], ["cargo", "xtask", "check", "--base", "base"]);
  assert.deepEqual(plan([], "base"), []);
});

test("docs and website changes avoid desktop checks", () => {
  const docs = plan(["docs/testing.md"], "base");
  assert.equal(docs.length, 1);
  assert.ok(docs[0].includes("guidance"));
  const site = plan(["apps/website/src/pages/index.astro"], "base");
  assert.ok(site.some((command) => command.includes("@catch/website")));
  assert.ok(!site.some((command) => command.includes("@catch/desktop-ui")));
});

test("only a successful clean ancestor under the same base and tools narrows follow-ups", (t) => {
  const before = process.cwd();
  const dir = mkdtempSync(join(tmpdir(), "catch-check-"));
  t.after(() => {
    process.chdir(before);
    rmSync(dir, { recursive: true, force: true });
  });
  // Do not let a caller's Git hook point the isolated test at another index or repository.
  for (const key of Object.keys(process.env)) {
    if (key.startsWith("GIT_")) {
      const value = process.env[key];
      t.after(() => {
        process.env[key] = value;
      });
      delete process.env[key];
    }
  }
  process.chdir(dir);
  const git = (...args: string[]) =>
    execFileSync(
      "git",
      [
        "-c",
        "core.hooksPath=disabled",
        "-c",
        "commit.gpgsign=false",
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.invalid",
        ...args,
      ],
      { encoding: "utf8" },
    );
  git("init", "-q");
  writeFileSync(".gitignore", "/target/\n");
  git("add", ".");
  git("commit", "-qm", "base");
  const base = git("rev-parse", "HEAD").trim();
  mkdirSync("crates/store/src", { recursive: true });
  writeFileSync(store, "");
  git("add", ".");
  git("commit", "-qm", "rust");
  const first = changes(base, false, "A");
  assert.deepEqual(first.paths, [store]);
  assert.deepEqual(changes(base, false, "A").paths, [store]);
  first.record();
  assert.deepEqual(changes(base, false, "A").paths, []);
  assert.deepEqual(changes(base, false, "B").paths, [store]);
  const forced = changes(base, true, "A");
  assert.deepEqual(forced.paths, [store]);
  forced.begin();
  assert.deepEqual(changes(base, false, "A").paths, [store]);
  forced.record();
  mkdirSync("apps/desktop/ui/src/features/onboarding", { recursive: true });
  writeFileSync(css, "");
  // An editor can change the working tree after the clean check but before Git lists the paths.
  assert.deepEqual(changedPaths(base, first.head), [store]);
  const dirty = changes(base, false, "A");
  assert.deepEqual(dirty.paths, [css]);
  git("add", ".");
  git("commit", "-qm", "css");
  assert.equal(dirty.record(), false);
  assert.deepEqual(changes(base, false, "A").paths, [css]);
  assert.deepEqual(changes(base, false, "B").paths.sort(), [css, store]);
  assert.deepEqual(changes(first.head, false, "A").paths, [css]);
  git("mv", store, "renamed.rs");
  writeFileSync(css, ".x {}");
  assert.deepEqual(changes(base, false, "A").paths.sort(), [css, store, "renamed.rs"]);
  git("add", ".");
  git("commit", "-qm", "rename");
  git("checkout", "-q", "-b", "different", base);
  writeFileSync("new.ts", "");
  git("add", ".");
  git("commit", "-qm", "different branch");
  assert.deepEqual(changes(base, false, "A").paths, ["new.ts"]);
});

test("generated checks cover catalog output and Rust inputs to either generator", () => {
  const generators = () => [
    ...metadata(),
    {
      name: "catch-desktop",
      manifest_path: "apps/desktop/src-tauri/Cargo.toml",
      dependencies: [{ name: "engine" }],
    },
    { name: "catch-telemetry", manifest_path: "crates/telemetry/Cargo.toml", dependencies: [] },
  ];
  for (const path of [
    "docs/TELEMETRY.md",
    "crates/telemetry/src/usage.rs",
    "crates/engine/src/agent_skill.rs",
  ]) {
    assert.ok(plan([path], "base", false, generators)[0].includes("generated"), path);
  }
});

test("removing the last use of a Rust dependency still runs cargo shear", () => {
  assert.ok(plan([store], "base", false, metadata)[0].includes("unused-deps"));
});

test("release notes changes check the rendered result even alongside CSS edits", () => {
  const notes = "scripts/release-promotion/notes-data.ts";
  for (const paths of [[notes], [css, notes]]) {
    assert.ok(plan(paths, "base").some((args) => args.includes("tests/ReleaseNotes.test.tsx")));
  }
});

test("shared install inputs and a forced run cover the website", () => {
  for (const path of [
    "pnpm-lock.yaml",
    "package.json",
    "apps/desktop/ui/package.json",
    "packages/bindings/package.json",
    "pnpm-workspace.yaml",
    ".npmrc",
    ".pnpmfile.cjs",
  ]) {
    assert.ok(
      plan([path], "base").some((args) => args.includes("@catch/website")),
      path,
    );
  }
  assert.ok(plan([], "base", true).some((args) => args.includes("@catch/website")));
});

test("automatic full fallback includes the same site checks as an explicit full run", () => {
  for (const path of [".node-version", "crates/unmapped/src/lib.rs", "crates/domain/src/lib.rs"]) {
    assert.deepEqual(plan([path], "base", false, metadata), plan([path], "base", true, metadata));
  }
});
