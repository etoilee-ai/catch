import assert from "node:assert/strict";
import { appendFileSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { exerciseApp, isolatedEnvironment, logOffsets, readHealth, recoveryDialog } from "./app.ts";

import { prepareFixture } from "./fixtures.ts";

const healthy = "1 INFO runtime.started\n2 INFO sync.synced\n3 INFO ui.ready\n4 INFO ui.responsive\n";
test("structured diagnostics preserve the actual failing code in the installer gate", () => {
  const data = mkdtempSync(join(tmpdir(), "catch-smoke-details-"));
  try {
    mkdirSync(join(data, "logs"));
    const log = join(data, "logs", "catch-2026-04-20.log");
    const offsets = new Map([[log, 0]]);
    writeFileSync(log, healthy + "5 INFO sync.timed timing=read:10000,index:50\n");
    assert.equal(readHealth(data, offsets), true);
    appendFileSync(log, "6 ERROR ui.render_failed page=projects\n");
    assert.throws(() => readHealth(data, offsets), /The app recorded ui\.render_failed/);
  } finally {
    rmSync(data, { recursive: true, force: true });
  }
});

test("each launch needs new complete health records, and a later renderer failure fails the gate", () => {
  const data = mkdtempSync(join(tmpdir(), "catch-smoke-health-"));
  try {
    mkdirSync(join(data, "logs"));
    const log = join(data, "logs", "catch-2026-04-20.log");
    writeFileSync(log, healthy + "5 ERROR ui.render_failed\n");
    const offsets = logOffsets(data);
    assert.equal(readHealth(data, offsets), false);
    appendFileSync(log, healthy.slice(0, -1));
    assert.equal(readHealth(data, offsets), false, "A partial append is not a complete healthy record");
    appendFileSync(log, "\n");
    assert.equal(readHealth(data, offsets), true);
    appendFileSync(log, "6 ERROR ui.render_failed\n");
    assert.throws(() => readHealth(data, offsets), /ui.render_failed/);
  } finally {
    rmSync(data, { recursive: true, force: true });
  }
});

test("ending the content process excuses only its own record", () => {
  const data = mkdtempSync(join(tmpdir(), "catch-smoke-ended-"));
  try {
    mkdirSync(join(data, "logs"));
    const log = join(data, "logs", "catch-2026-04-20.log");
    writeFileSync(log, healthy + "5 ERROR ui.process_ended\n");
    const offsets = new Map([[log, 0]]);
    assert.throws(() => readHealth(data, offsets), /ui.process_ended/);
    assert.equal(readHealth(data, offsets, true), true);
    appendFileSync(log, "6 ERROR ui.render_failed\n");
    assert.throws(() => readHealth(data, offsets, true), /ui.render_failed/);
  } finally {
    rmSync(data, { recursive: true, force: true });
  }
});

test("the smoke test looks for the recovery dialog the page words", () => {
  const page = readFileSync(
    new URL("../../apps/desktop/ui/src/app/recovery-text.ts", import.meta.url),
    "utf8",
  );
  for (const words of Object.values(recoveryDialog))
    for (const text of Object.values(words)) assert.ok(page.includes(`"${text}"`), text);
});

test("the app gets a closed environment rooted only in its isolated home", () => {
  const home = mkdtempSync(join(tmpdir(), "catch-smoke-env-"));
  try {
    const environment = isolatedEnvironment(home, join(home, "data"));
    assert.deepEqual(
      Object.keys(environment).sort(),
      [
        "CATCH_DATA_DIR",
        "CATCH_TELEMETRY",
        "CFFIXED_USER_HOME",
        "CLAUDE_CONFIG_DIR",
        "CODEX_HOME",
        "HOME",
        "LANG",
        "PATH",
        "TMPDIR",
        "XDG_CACHE_HOME",
        "XDG_CONFIG_HOME",
        "XDG_DATA_HOME",
      ].sort(),
    );
    assert.equal(isolatedEnvironment(home, join(home, "data"), true).CATCH_SMOKE_BACKTRACE, "1");
    for (const [name, value] of Object.entries(environment))
      if (name !== "LANG" && name !== "PATH" && name !== "CATCH_TELEMETRY")
        assert.ok(value === home || value.startsWith(home + "/"));
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("an early process exit keeps its startup error instead of a secondary missing-database error", async () => {
  const root = mkdtempSync(join(tmpdir(), "catch-smoke-exit-"));
  try {
    const fixture = prepareFixture(join(root, "home"));
    // Node with closed stdin exits immediately; no app or model process is needed for this guard.
    await assert.rejects(
      exerciseApp(process.execPath, join(root, "data"), fixture, join(root, "output"), true),
      /exited before becoming healthy/,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the smoke app receives the ready logging flag when recovery opts in", async () => {
  const root = mkdtempSync(join(tmpdir(), "catch-smoke-ready-"));
  try {
    const fixture = prepareFixture(join(root, "home"));
    for (const logsEachReady of [false, true]) {
      const output = join(root, String(logsEachReady));
      await assert.rejects(
        exerciseApp(process.execPath, join(root, "data"), fixture, output, true, {
          launchArguments: ["-e", "console.log(process.env.CATCH_SMOKE_LOG_UI_READY)"],
          page: {
            logsEachReady,
            dialog: recoveryDialog.zh,
            endContent: () => assert.fail("The probe never becomes healthy"),
            look: () => assert.fail("The probe never becomes healthy"),
            press: () => assert.fail("The probe never becomes healthy"),
          },
        }),
        /exited before becoming healthy/,
      );
      assert.equal(
        readFileSync(join(output, "process.log"), "utf8").trim(),
        logsEachReady ? "1" : "undefined",
      );
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
