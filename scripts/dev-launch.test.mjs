import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createNoticeRelay, prepareAgents, runDev } from "./dev-launch.mjs";

test("the notice waits for cleanup even when its markers span chunks", () => {
  let output = "";
  const relay = createNoticeRelay((text) => (output += text));
  relay.push("compiler output\r\n[catch:launch-no");
  assert.equal(output, "compiler output\r\n");
  relay.push("tice:start]\r\n\n  │ \x1b[1;31mCatch is already running\x1b[0m\r\n");
  relay.push("[catch:launch-notice:end]\r\nVite stopped with SIGTERM\r\n");
  assert.equal(output, "compiler output\r\nVite stopped with SIGTERM\r\n");
  relay.finish();
  assert.equal(
    output,
    "compiler output\r\nVite stopped with SIGTERM\r\n\n  │ \x1b[1;31mCatch is already running\x1b[0m\r\n",
    "Keep the launch notice after cleanup output (docs/adr/0002-desktop-shell-and-ipc.md §7)",
  );
});

test("ordinary diagnostics keep their bytes and an unfinished final line", () => {
  let output = "";
  const relay = createNoticeRelay((text) => (output += text));
  relay.push("\x1b[31mreal error\x1b[0m\r\nlast line");
  assert.equal(output, "\x1b[31mreal error\x1b[0m\r\nlast line");
  relay.finish();
  assert.equal(output, "\x1b[31mreal error\x1b[0m\r\nlast line");
});

test("a split CRLF marker is deferred but a marker inside ordinary output is preserved", () => {
  let output = "";
  const relay = createNoticeRelay((text) => (output += text));
  relay.push("[catch:launch-notice:start]\r");
  assert.equal(output, "");
  relay.push("\nnotice\n[catch:launch-notice:end]\n");
  relay.push("ordinary ");
  assert.equal(output, "ordinary ");
  relay.push("[catch:launch-notice:start]\n");
  relay.finish();
  assert.equal(output, "ordinary [catch:launch-notice:start]\nnotice\n");
});

test("the real child drains both streams before the notice and keeps its exit code", async () => {
  const dir = mkdtempSync(join(tmpdir(), "catch-dev-launch-"));
  try {
    const cliPath = join(dir, "cli.mjs");
    writeFileSync(
      cliPath,
      `
      if (process.env.CATCH_DEV_LAUNCH_NOTICE !== "1") process.exit(99);
      process.stderr.write("[catch:launch-notice:start]\\n\\n  │ Catch is already running\\n\\n[catch:launch-notice:end]\\n");
      process.stdout.write("stdout cleanup\\n");
      setTimeout(() => {
        process.stderr.write("real failure after the desktop exit\\n");
        process.exitCode = 7;
      }, 20);
      `,
    );
    let output = "";
    const sink = { write: (text) => (output += text) };
    const { code, signal } = await runDev([], {
      cliPath,
      env: {
        HOME: dir,
        USERPROFILE: dir,
        ...(process.env.SYSTEMROOT ? { SYSTEMROOT: process.env.SYSTEMROOT } : {}),
      },
      stdout: sink,
      stderr: sink,
    });
    assert.equal(code, 7);
    assert.equal(signal, null);
    assert.ok(output.includes("stdout cleanup\n"));
    assert.ok(output.includes("real failure after the desktop exit\n"));
    assert.ok(output.endsWith("\n  │ Catch is already running\n\n"));
    assert.ok(!output.includes("[catch:launch-notice:"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("pnpm dev still starts when the adapters cannot be prepared, and says how to get them", () => {
  const dir = mkdtempSync(join(tmpdir(), "catch-dev-agents-"));
  try {
    let output = "";
    const stderr = { write: (text) => (output += text) };
    const ready = join(dir, "ready.mjs");
    writeFileSync(ready, "process.exitCode = 0;");
    assert.equal(prepareAgents({ script: ready, stderr }), true);
    assert.equal(output, "");
    const offline = join(dir, "offline.mjs");
    writeFileSync(offline, "process.exitCode = 1;");
    assert.equal(prepareAgents({ script: offline, stderr }), false);
    assert.ok(
      output.includes("pnpm agents:bundle"),
      "Name the step that fetches the adapters (README.md 首次启动桌面端)",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
