import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { initializeAgent } from "./agents.ts";

async function probe(script: string, timeout = 2_000) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "catch-adapter-smoke-")));
  try {
    const program = join(root, "agent.cjs");
    writeFileSync(program, script);
    await initializeAgent(process.execPath, [program], join(root, "home"), undefined, timeout);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const result = {
  protocolVersion: 2,
  info: { name: "test-adapter", version: "1" },
  capabilities: { session: {} },
};
const response = (body: unknown) =>
  `console.log(${JSON.stringify(JSON.stringify({ jsonrpc: "2.0", id: 1, ...(body as object) }))});`;

test("the probe keeps stdin open, initializes only, and isolates agent configuration", async () => {
  await probe(`
    const assert = require('node:assert/strict');
    const { join } = require('node:path');
    require('node:readline').createInterface({input:process.stdin}).on('line', line => {
      const request = JSON.parse(line);
      assert.equal(request.method, 'initialize');
      assert.equal(request.params.protocolVersion, 2);
      assert.equal(process.env.CLAUDE_CONFIG_DIR, join(process.cwd(), '.claude'));
      assert.equal(process.env.CLAUDE_CODE_EXECUTABLE, join(process.cwd(), 'unavailable-cli'));
      assert.equal(process.env.CODEX_HOME, join(process.cwd(), '.codex'));
      assert.equal(process.env.ANTHROPIC_API_KEY, undefined);
      assert.equal(process.env.NODE_OPTIONS, undefined);
      ${response({ result })}
    });
  `);
});

test("startup crashes and clean exits without a response fail with their diagnostics", async () => {
  await assert.rejects(
    probe(`console.error('ReferenceError: SharedArrayBuffer is not defined'); process.exit(1);`),
    /SharedArrayBuffer is not defined/u,
  );
  await assert.rejects(probe(""), /exited before initialize/u);
  await assert.rejects(initializeAgent("/unavailable-catch-probe", [], tmpdir()), /ENOENT/u);
});

test("v2 without session capabilities fails as it does in native chat", async () => {
  for (const session of [undefined, null, [], "unsupported"])
    await assert.rejects(
      probe(response({ result: { ...result, capabilities: { session } } })),
      /session capabilities/u,
    );
});

test("initialize errors, a different protocol and missing implementation info fail", async () => {
  for (const [body, expected] of [
    [{ error: { code: -32603 } }, /ACP initialize failed/u],
    [{ result: { ...result, protocolVersion: 1 } }, /negotiate ACP v2/u],
    [{ result: { ...result, info: undefined } }, /identify the adapter/u],
  ] as const)
    await assert.rejects(probe(response(body)), expected);
});

test("a hung adapter is terminated at the initialization deadline", async () => {
  await assert.rejects(probe("setInterval(() => {}, 1000);", 100), /timed out/u);
});

test("malformed and oversized protocol output fail without leaving the adapter running", async () => {
  await assert.rejects(probe("console.log('not json'); setInterval(() => {}, 1000);"), /JSON/u);
  await assert.rejects(
    probe("process.stdout.write('x'.repeat(1024 * 1024 + 1)); setInterval(() => {},1000);"),
    /exceeded 1 MiB/u,
  );
});

test(
  "Unix cleanup includes a CLI descendant after its adapter leader exits",
  {
    skip: process.platform === "win32" ? "Windows cleanup uses taskkill /T" : false,
  },
  async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "catch-probe-descendant-")));
    const pidFile = join(root, "pid");
    try {
      await assert.rejects(
        probe(`
      const {spawn} = require('node:child_process');
      const child=spawn(process.execPath,['--eval','setInterval(()=>{},1000)'],{stdio:'ignore'});
      require('node:fs').writeFileSync(${JSON.stringify(pidFile)},String(child.pid));
      child.unref();
    `),
        /exited before initialize/u,
      );
      assert.ok(existsSync(pidFile));
      const pid = Number(readFileSync(pidFile, "utf8"));
      const deadline = Date.now() + 2_000;
      while (true) {
        try {
          process.kill(pid, 0);
        } catch (error) {
          assert.equal((error as NodeJS.ErrnoException).code, "ESRCH");
          break;
        }
        assert.ok(Date.now() < deadline, "the CLI descendant survived probe cleanup");
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
    } finally {
      if (existsSync(pidFile)) {
        try {
          process.kill(Number(readFileSync(pidFile, "utf8")), "SIGKILL");
        } catch {
          // Best-effort cleanup preserves the regression assertion's own failure.
        }
      }
      rmSync(root, { recursive: true, force: true });
    }
  },
);
