import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

for (const target of ["x86_64-apple-darwin", "aarch64-apple-darwin"]) {
  test(
    `macOS staging signs resource executables before bundling (${target})`,
    { skip: process.platform === "win32" },
    () => {
      const root = mkdtempSync(join(tmpdir(), "catch-cli-staging-"));
      try {
        mkdirSync(join(root, "scripts"));
        mkdirSync(join(root, "tools"));
        mkdirSync(join(root, "apps/desktop/src-tauri"), { recursive: true });
        writeFileSync(join(root, "package.json"), '{"type":"module"}');
        for (const script of ["bundle-cli.ts", "cli-command.ts"])
          copyFileSync(new URL(script, import.meta.url), join(root, "scripts", script));
        writeFileSync(join(root, "apps/desktop/src-tauri/tauri.conf.json"), '{"version":"1.0.0"}');
        const executable = join(root, "compiled");
        const log = join(root, "signatures.jsonl");
        writeFileSync(executable, "unsigned fixture");
        writeFileSync(
          join(root, "tools/cargo"),
          `#!${process.execPath}\nfor (const name of ['catch', 'catch-background-sync']) console.log(JSON.stringify({reason:'compiler-artifact',target:{name},executable:process.env.CATCH_TEST_EXECUTABLE}));\n`,
          { mode: 0o755 },
        );
        writeFileSync(
          join(root, "tools/codesign"),
          `#!${process.execPath}\nimport { appendFileSync } from 'node:fs'; appendFileSync(process.env.CATCH_TEST_SIGNATURE_LOG, JSON.stringify(process.argv.slice(2))+'\\n');\n`,
          { mode: 0o755 },
        );
        for (const channel of ["nightly", "stable"]) {
          writeFileSync(log, "");
          execFileSync(process.execPath, [join(root, "scripts/bundle-cli.ts")], {
            env: {
              ...process.env,
              PATH: `${join(root, "tools")}:${process.env.PATH}`,
              CATCH_CARGO_TARGET: target,
              CATCH_RELEASE_CHANNEL: channel,
              CATCH_TEST_EXECUTABLE: executable,
              CATCH_TEST_SIGNATURE_LOG: log,
            },
            stdio: "pipe",
          });
          const signed = readFileSync(log, "utf8")
            .trim()
            .split("\n")
            .map((line) => JSON.parse(line) as string[]);
          assert.equal(signed.length, channel === "nightly" ? 2 : 1);
          for (const args of signed) assert.deepEqual(args.slice(0, 3), ["--force", "--sign", "-"]);
          assert.ok(signed.some((args) => args.at(-1)?.endsWith("background/catch-background-sync")));
        }
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  );
}
