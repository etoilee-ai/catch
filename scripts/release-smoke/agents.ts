import assert from "node:assert/strict";
import { spawn, execFile, type ChildProcessWithoutNullStreams } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { promisify } from "node:util";

const object = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function validateInitialize(message: Record<string, unknown>) {
  assert.equal(message.jsonrpc, "2.0");
  assert.equal(message.error, undefined, `ACP initialize failed: ${JSON.stringify(message.error)}`);
  const result = message.result;
  assert.ok(object(result), "ACP initialize must return a result");
  assert.equal(result.protocolVersion, 2, "Packaged ACP adapter must negotiate ACP v2");
  assert.ok(
    object(result.capabilities) && object(result.capabilities.session),
    "Packaged ACP adapter must advertise session capabilities (runtime_v2::open)",
  );
  assert.ok(
    object(result.info) && typeof result.info.name === "string" && typeof result.info.version === "string",
    "ACP initialize must identify the adapter",
  );
}

/** Explicit platform necessities only; no runner credentials or JavaScript preload options. */
export function agentEnvironment(home: string): Record<string, string> {
  mkdirSync(home, { recursive: true });
  const system = process.platform === "win32" ? process.env.SystemRoot : undefined;
  assert.ok(process.platform !== "win32" || system, "Windows probes require SystemRoot");
  return {
    ...(system ? { SystemRoot: system, WINDIR: system, ComSpec: join(system, "System32", "cmd.exe") } : {}),
    PATH: system ? [join(system, "System32"), system].join(";") : "/usr/bin:/bin",
    HOME: home,
    USERPROFILE: home,
    APPDATA: home,
    LOCALAPPDATA: home,
    TMPDIR: home,
    TEMP: home,
    TMP: home,
    XDG_CONFIG_HOME: join(home, ".config"),
    XDG_CACHE_HOME: join(home, ".cache"),
    CLAUDE_CONFIG_DIR: join(home, ".claude"),
    CLAUDE_CODE_EXECUTABLE: join(home, "unavailable-cli"),
    CLAUDE_AGENT_ACP_PROTOCOL: "auto",
    CODEX_HOME: join(home, ".codex"),
  };
}

async function stop(child: ChildProcessWithoutNullStreams, closed: Promise<void>) {
  if (child.pid) {
    if (process.platform === "win32") {
      if (child.exitCode === null && child.signalCode === null) {
        try {
          await promisify(execFile)(
            join(process.env.SystemRoot!, "System32", "taskkill.exe"),
            ["/PID", String(child.pid), "/T", "/F"],
            { timeout: 5_000, windowsHide: true },
          );
        } catch (error) {
          // The child can exit between the check and taskkill; observe that exit before deciding.
          if (child.exitCode === null && child.signalCode === null) throw error;
        }
      }
    } else {
      try {
        // Include a CLI descendant even when the adapter leader has already exited.
        process.kill(-child.pid, "SIGKILL");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
      }
    }
  }
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      closed,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("ACP probe did not stop within 5 seconds")), 5_000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** Initialize the actual packaged process; never send a session or model-work request. */
export async function initializeAgent(
  program: string,
  args: string[],
  home: string,
  env = agentEnvironment(home),
  timeoutMs = 15_000,
) {
  const child = spawn(program, args, {
    cwd: home,
    env,
    detached: process.platform !== "win32",
    windowsHide: true,
    stdio: "pipe",
  });
  const closed = new Promise<void>((resolve) => child.once("close", () => resolve()));
  const lines = createInterface({ input: child.stdout });
  let tail = "";
  let bytes = 0;
  let timer: NodeJS.Timeout | undefined;
  try {
    await new Promise<void>((resolve, reject) => {
      const fail = (reason: string) => reject(new Error(`${reason}\n${tail}`));
      child.once("error", reject);
      child.stdin.on("error", reject);
      child.stderr.on("data", (chunk: Buffer) => {
        tail = (tail + chunk.toString()).slice(-8192);
      });
      child.stdout.on("data", (chunk: Buffer) => {
        bytes += chunk.length;
        if (bytes > 1024 * 1024) fail("ACP initialize output exceeded 1 MiB");
      });
      child.once("close", (code, signal) => fail(`ACP exited before initialize: ${code ?? signal}`));
      lines.on("line", (line) => {
        try {
          const message: unknown = JSON.parse(line);
          assert.ok(object(message), "ACP message must be an object");
          if (message.id === 1 && message.method === undefined) {
            validateInitialize(message);
            resolve();
          } else if (message.id !== undefined) {
            fail("ACP initialize unexpectedly requested client work");
          }
        } catch (error) {
          reject(error);
        }
      });
      timer = setTimeout(() => fail("ACP initialize timed out"), timeoutMs);
      // Keep stdin open until the reply; EOF can abort a Codex app-server handshake.
      child.stdin.write(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            protocolVersion: 2,
            info: { name: "catch-package-smoke", version: "1" },
            capabilities: {},
          },
        }) + "\n",
      );
    });
  } finally {
    clearTimeout(timer);
    lines.close();
    await stop(child, closed);
  }
}
