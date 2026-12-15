// The same offline ACP peer as Linux browser flows, reached through the installed app's UI.
import assert from "node:assert/strict";
import { chmodSync, copyFileSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { Fixture } from "./fixtures.ts";
import type { ConversationControl, NativeAction } from "./native-conversation.ts";

type Event = { event: string; pid: number; session?: string; text?: string };
const prompt = "Catch offline continuation probe";
const reply = `Received. This is the scripted reply to: ${prompt}`;

function events(path: string): Event[] {
  const text = readFileSync(path, "utf8");
  // A writer can still be appending its last line.
  return text
    .split("\n")
    .slice(0, -1)
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Event);
}

export function verifyContinuation(trace: Event[], sessions: Fixture["sessions"]) {
  const resumed = trace.filter((event) => event.event === "resume");
  assert.deepEqual(
    resumed.map((event) => event.session),
    sessions.map((session) => session.id),
    "Continue must resume each source session, not start a new conversation",
  );
  assert.equal(
    trace.some((event) => event.event === "new_session"),
    false,
  );
  assert.deepEqual(
    trace.filter((event) => event.event === "started").map((event) => event.pid),
    resumed.map((event) => event.pid),
    "Only the resumed ACP processes may start",
  );
  assert.equal(trace.filter((event) => event.event === "initialize").length, sessions.length);
  const sent = trace.filter((event) => event.event === "prompt");
  assert.deepEqual(
    sent.map((event) => [event.session, event.text]),
    sessions.map((session) => [session.id, prompt]),
    "Each deliberate send must reach that session exactly once",
  );
  for (const session of sessions) {
    const loaded = resumed.find((event) => event.session === session.id)!;
    assert.equal(
      trace.filter(
        (event) => event.event === "completed" && event.session === session.id && event.pid === loaded.pid,
      ).length,
      1,
    );
  }
}

async function until(ready: () => boolean, what: string, timeoutMs = 45_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (ready()) return;
    await delay(200);
  }
  throw new Error(`Installed continuation timed out: ${what}`);
}

function absent(pid: number) {
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH") return true;
    throw error;
  }
}

export function prepareContinuation(
  binary: string,
  fixture: Fixture,
  control: ConversationControl,
  output: string,
) {
  assert.ok(statSync(binary).isFile(), "An external, test-only ACP peer is required");
  const root = join(fixture.home, "offline-agent");
  mkdirSync(root, { recursive: true });
  const peer = (name: string) => {
    const path = join(root, `${name}${process.platform === "win32" ? ".exe" : ""}`);
    copyFileSync(resolve(binary), path);
    if (process.platform !== "win32") chmodSync(path, 0o755);
    return path;
  };
  const claude = peer("catch-fake-claude-acp-agent");
  const codex = peer("catch-fake-codex-acp-agent");
  const trace = join(root, "trace.jsonl");
  writeFileSync(trace, "");
  const environment = {
    CATCH_CLAUDE_PATH: claude,
    CATCH_CLAUDE_AGENT_ACP_PATH: claude,
    CATCH_CODEX_PATH: codex,
    CATCH_CODEX_ACP_PATH: codex,
    CATCH_SMOKE_ACP_TRACE: trace,
  };
  return {
    environment,
    async exercise(pid: number) {
      try {
        const act = (action: NativeAction) =>
          until(() => control(pid, action), `${action.action} ${action.role} ${action.name}`);
        const find = (role: NativeAction["role"], name: string, exact = true): NativeAction => ({
          action: "find",
          role,
          name,
          exact,
        });
        await until(() => {
          if (control(pid, find("button", "Enter Catch")))
            control(pid, { action: "press", role: "button", name: "Enter Catch" });
          return control(pid, find("button", "All projects"));
        }, "onboarding or project navigation");
        assert.equal(events(trace).length, 0, "Reading a source must not start an agent");
        for (const session of fixture.sessions) {
          await act({ action: "press", role: "button", name: "All projects", within: "Pages" });
          await act({
            action: "press",
            role: "button",
            name: session.prompt.split(/\r?\n/u)[0].trim().slice(0, 12),
            prefix: true,
          });
          await act({ action: "press", role: "button", name: "Continue" });
          await act(find("input", "Message to the agent"));
          await until(
            () => events(trace).some((event) => event.event === "resume" && event.session === session.id),
            "resume receipt",
          );
          assert.equal(
            events(trace).filter((event) => event.event === "prompt" && event.session === session.id).length,
            0,
            "Continue must not send a prompt on its own",
          );
          await act({ action: "fill", role: "input", name: "Message to the agent", value: prompt });
          await act({ action: "press", role: "button", name: "Send" });
          await act(find("text", reply, false));
          await until(
            () => events(trace).some((event) => event.event === "completed" && event.session === session.id),
            "completed turn",
          );
          // The renderer must consume the end-of-turn response before closing the connection.
          await act(find("button", "Send"));
          await act({ action: "press", role: "button", name: "Continue with another agent or copy context" });
          await act({ action: "press", role: "menuitem", name: "Close connection" });
          const resumed = events(trace).find(
            (event) => event.event === "resume" && event.session === session.id,
          )!;
          await until(() => absent(resumed.pid), "owned ACP process exit", 15_000);
          await act(find("button", "Continue"));
          assert.equal(absent(pid), false, "Closing a connection must leave the installed app running");
        }
        const audit = events(trace);
        verifyContinuation(audit, fixture.sessions);
        writeFileSync(
          join(output, "continuation.json"),
          JSON.stringify(
            {
              result: "passed",
              transport: "external offline ACP v1 peer",
              sessions: fixture.sessions.map(({ agent, id }) => ({ agent, id })),
              reply: "visible",
              closed: true,
            },
            null,
            2,
          ) + "\n",
        );
      } finally {
        writeFileSync(join(output, "continuation-trace.jsonl"), readFileSync(trace));
      }
    },
  };
}
