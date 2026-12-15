import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve as absolute } from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";
import { agentEnvironment } from "./agents.ts";
import { prepareContinuation, verifyContinuation } from "./continuation.ts";
import { assertSourcesUnchanged, prepareFixture } from "./fixtures.ts";

test("continuation evidence rejects new sessions, duplicate sends and incomplete turns", () => {
  const session = {
    agent: "codex",
    id: "recorded-session",
    prompt: "recorded prompt",
    reply: "recorded reply",
  };
  const valid = [
    { event: "started", pid: 12 },
    { event: "initialize", pid: 12 },
    { event: "resume", pid: 12, session: session.id },
    { event: "prompt", pid: 12, session: session.id, text: "Catch offline continuation probe" },
    { event: "completed", pid: 12, session: session.id },
  ];
  verifyContinuation(valid, [session]);
  assert.throws(() =>
    verifyContinuation(
      valid.filter((event) => event.event !== "resume"),
      [session],
    ),
  );
  assert.throws(() => verifyContinuation([...valid, valid[3]], [session]));
  assert.throws(() =>
    verifyContinuation(
      valid.filter((event) => event.event !== "completed"),
      [session],
    ),
  );
  assert.throws(() => verifyContinuation([...valid, { event: "new_session", pid: 12 }], [session]));
  assert.throws(() =>
    verifyContinuation(
      valid.map((event) => (event.event === "resume" ? { ...event, session: "other" } : event)),
      [session],
    ),
  );
});

test(
  "the Linux offline peer resumes, replies and exits without touching source records",
  {
    skip: !process.env.CATCH_SMOKE_OFFLINE_AGENT
      ? "set CATCH_SMOKE_OFFLINE_AGENT to the native test-only peer"
      : false,
  },
  async () => {
    const root = mkdtempSync(join(tmpdir(), "catch-offline-continue-"));
    const fixture = prepareFixture(join(root, "home"));
    const session = fixture.sessions.find((recorded) => recorded.agent === "codex")!;
    const prepared = prepareContinuation(
      absolute(process.env.CATCH_SMOKE_OFFLINE_AGENT!),
      fixture,
      () => {
        throw new Error("This contract test uses stdio only");
      },
      root,
    );
    const child = spawn(prepared.environment.CATCH_CODEX_ACP_PATH, [], {
      cwd: fixture.project,
      env: { ...agentEnvironment(fixture.home), ...prepared.environment },
      stdio: "pipe",
    });
    const closed = new Promise<number | null>((resolve, reject) => {
      child.once("close", resolve);
      child.once("error", reject);
    });
    const lines = createInterface({ input: child.stdout });
    let reply = "";
    let stderr = "";
    child.stderr.on("data", (chunk) => {
      stderr += String(chunk);
    });
    lines.on("line", (line) => {
      const value = JSON.parse(line);
      if (value.method === "session/update") reply += value.params.update.content?.text ?? "";
    });
    const ask = (id: number, method: string, params: object) =>
      new Promise<Record<string, unknown>>((resolve, reject) => {
        const timeout = setTimeout(
          () => reject(new Error(`Offline peer timed out: ${method}\n${stderr}`)),
          5000,
        );
        const receive = (line: string) => {
          const message = JSON.parse(line);
          if (message.id !== id) return;
          clearTimeout(timeout);
          lines.off("line", receive);
          if (message.error) reject(new Error(JSON.stringify(message.error)));
          else resolve(message.result);
        };
        lines.on("line", receive);
        child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
      });
    try {
      await ask(1, "initialize", { protocolVersion: 1, clientCapabilities: {} });
      await ask(2, "session/load", { sessionId: session.id, cwd: fixture.project, mcpServers: [] });
      await ask(3, "session/prompt", {
        sessionId: session.id,
        prompt: [{ type: "text", text: "Catch offline continuation probe" }],
      });
      assert.equal(reply, "Received. This is the scripted reply to: Catch offline continuation probe");
      child.stdin.end();
      assert.equal(await closed, 0);
      const trace = readFileSync(prepared.environment.CATCH_SMOKE_ACP_TRACE, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      verifyContinuation(trace, [session]);
      assertSourcesUnchanged(fixture);
    } finally {
      child.kill("SIGKILL");
      await closed;
      lines.close();
      rmSync(root, { recursive: true, force: true });
    }
  },
);
