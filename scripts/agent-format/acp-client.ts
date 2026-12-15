import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";

type Wire = Record<string, any>;

/** Bounded stdio probe used only inside the offline recording container. */
export class StdioClient {
  private child: ChildProcessWithoutNullStreams;
  private next = 0;
  private pending = new Map<number, { resolve: (value: Wire) => void; reject: (error: Error) => void }>();
  readonly updates: Wire[] = [];
  protected failure?: Error;
  protected stderr = "";
  constructor(program: string, args: string[], cwd: string, env: Record<string, string>) {
    this.child = spawn(program, args, { cwd, env, detached: true, stdio: "pipe" });
    this.child.on("error", (error) => this.fail(error));
    this.child.on("exit", (code) => this.fail(new Error(`Recorder process exited ${code}: ${this.stderr}`)));
    this.child.stderr.on("data", (bytes) => {
      this.stderr = (this.stderr + bytes).slice(-4000);
    });
    let lineBytes = 0;
    this.child.stdout.on("data", (bytes: Buffer) => {
      for (const byte of bytes) {
        lineBytes = byte === 10 ? 0 : lineBytes + 1;
        if (lineBytes > 1024 * 1024) this.fail(new Error("Recorder message exceeds probe bound"));
      }
    });
    createInterface({ input: this.child.stdout }).on("line", (line) => {
      try {
        const message: Wire = JSON.parse(line);
        if (typeof message.id === "number" && !message.method) {
          const pending = this.pending.get(message.id);
          this.pending.delete(message.id);
          if (message.error) pending?.reject(new Error(JSON.stringify(message.error)));
          else pending?.resolve(message.result);
        } else if (message.id !== undefined) {
          this.child.stdin.write(
            JSON.stringify({
              jsonrpc: "2.0",
              id: message.id,
              error: { code: -32601, message: "unsupported" },
            }) + "\n",
          );
        } else {
          if (this.updates.length >= 4096) throw new Error("Recorder update limit exceeded");
          this.updates.push(message);
        }
      } catch (error) {
        this.fail(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }
  private fail(error: Error) {
    this.failure ??= error;
    for (const pending of this.pending.values()) pending.reject(this.failure);
    this.pending.clear();
  }
  async request(method: string, params: Wire): Promise<Wire> {
    if (this.failure) throw this.failure;
    const id = ++this.next;
    const result = new Promise<Wire>((resolve, reject) => this.pending.set(id, { resolve, reject }));
    this.child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    const timer = setTimeout(
      () => this.fail(new Error(`Recorder timeout: ${method}: ${this.stderr}`)),
      45_000,
    );
    try {
      return await result;
    } finally {
      clearTimeout(timer);
    }
  }
  notify(method: string) {
    this.child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method }) + "\n");
  }
  async waitForUpdate(matches: (message: Wire) => boolean) {
    const deadline = Date.now() + 45_000;
    while (Date.now() < deadline) {
      if (this.failure) throw this.failure;
      const update = this.updates.find(matches);
      if (update) return update;
      await delay(10);
    }
    throw new Error("Timed out waiting for a recorder notification");
  }
  async close() {
    if (this.child.exitCode !== null || this.child.signalCode !== null) return;
    const closed = new Promise<void>((resolve) => this.child.once("close", () => resolve()));
    if (this.child.pid) process.kill(-this.child.pid, "SIGKILL");
    await closed;
  }
}

export class AcpClient extends StdioClient {
  async idle(session: string, after: number) {
    const deadline = Date.now() + 45_000;
    while (Date.now() < deadline) {
      if (this.failure) throw this.failure;
      const updates = this.updates.slice(after).filter((n) => n.params?.sessionId === session);
      const running = updates.findIndex((n) =>
        ["running", "requires_action"].includes(n.params.update?.state),
      );
      if (running >= 0 && updates.slice(running + 1).some((n) => n.params.update?.state === "idle"))
        return updates;
      await delay(10);
    }
    throw new Error(`ACP idle timeout: ${this.stderr}`);
  }
  diagnostics() {
    return { updates: diagnosticUpdates(this.updates) };
  }
}

export function diagnosticUpdates(updates: Wire[]) {
  return updates
    .filter((event) => event.method === "session/update")
    .map((event) => {
      const u = event.params?.update;
      return {
        state: ["running", "idle", "requires_action"].includes(u?.state) ? u.state : undefined,
        stopReason: ["end_turn", "cancelled", "error", "max_tokens", "refusal", "max_turn_requests"].includes(
          u?.stopReason,
        )
          ? u.stopReason
          : undefined,
        errorCode: typeof u?.error?.code === "number" ? u.error.code : undefined,
        contentBlocks: Array.isArray(u?.content) ? u.content.length : undefined,
      };
    });
}

/**
 * Catch's native chat cannot yet show indeterminate activity, so it relies on an
 * adapter never reporting `unknown` for the conversation's own session. Subagent sessions may.
 */
export function reportsUnknownActivity(updates: Wire[], session: string): boolean {
  return updates.some(
    (event) =>
      event.method === "session/update" &&
      event.params?.sessionId === session &&
      event.params.update?.sessionUpdate === "state_update" &&
      event.params.update.state === "unknown",
  );
}
