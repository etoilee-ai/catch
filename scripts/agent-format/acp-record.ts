import { cp, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { AcpClient, reportsUnknownActivity } from "./acp-client.ts";
import { fakeModel } from "./fake-model.ts";

function replyText(updates: Record<string, any>[]): string {
  const messages = new Map<string, string>();
  for (const event of updates) {
    const update = event.params?.update;
    if (update?.sessionUpdate === "agent_message_chunk" && update.content?.type === "text")
      messages.set(update.messageId, (messages.get(update.messageId) ?? "") + update.content.text);
    if (update?.sessionUpdate === "agent_message" && Array.isArray(update.content))
      messages.set(
        update.messageId,
        update.content
          .filter((part: any) => part.type === "text")
          .map((part: any) => part.text)
          .join(""),
      );
  }
  return [...messages.values()].join("\n");
}

async function records(root: string): Promise<Record<string, any>[]> {
  const result: Record<string, any>[] = [];
  for (const entry of await readdir(root, { withFileTypes: true })) {
    const path = join(root, entry.name);
    if (entry.isDirectory()) result.push(...(await records(path)));
    else if (entry.name.endsWith(".jsonl")) {
      const body = await readFile(path, "utf8");
      for (const line of body.split("\n").filter(Boolean)) result.push(JSON.parse(line));
    }
  }
  return result;
}

async function verifyReplay(client: AcpClient, session: string, cwd: string, reply: string) {
  const after = client.updates.length;
  await client.request("session/resume", { sessionId: session, cwd, replayFrom: { type: "start" } });
  const updates = client.updates.slice(after).filter((n) => n.params?.sessionId === session);
  if (!updates.some((n) => n.params.update?.sessionUpdate === "replay_complete"))
    throw new Error("ACP resumed without completing requested history replay");
  if (!replyText(updates).includes(reply)) throw new Error("ACP replay lost the recorded reply");
  await client.request("session/close", { sessionId: session });
}

/** Proves insertion acknowledgement against the native file, never a message-text/time match. */
export async function recordAcp(root: string, parentEnv: Record<string, string>) {
  const output: Record<string, unknown> = {};
  for (const agent of ["claude", "codex"]) {
    const home = join(root, `acp-${agent}`);
    const project = join(home, "project");
    const claude = join(home, ".claude");
    const codex = join(home, ".codex");
    for (const path of [home, project, claude, codex]) await mkdir(path, { recursive: true });
    const marker = `CATCH_FORMAT_ACP_${agent.toUpperCase()}`;
    const reply = `CATCH_FORMAT_REPLY_ACP_${agent.toUpperCase()}`;
    const model = await fakeModel({ [marker]: [{ text: reply }] });
    const env = {
      ...parentEnv,
      HOME: home,
      XDG_CONFIG_HOME: join(home, ".config"),
      XDG_CACHE_HOME: join(home, ".cache"),
      CLAUDE_CONFIG_DIR: claude,
      CODEX_HOME: codex,
      // The resumed transcript owns model selection; pin only the local provider.
      ANTHROPIC_BASE_URL: model.url,
      CLAUDE_AGENT_ACP_PROTOCOL: "auto",
      CLAUDE_CODE_ENTRYPOINT: "catch",
      CLAUDE_CODE_EXECUTABLE: "/usr/local/bin/claude",
      CODEX_PATH: "/usr/local/bin/codex",
    };
    await writeFile(
      join(codex, "config.toml"),
      `model = "catch-format"\nmodel_provider = "catch_format"\nsandbox_mode = "danger-full-access"\napproval_policy = "never"\n[model_providers.catch_format]\nname = "Catch format test"\nbase_url = "${model.url}/v1"\nwire_api = "responses"\nrequires_openai_auth = false\nsupports_websockets = false\nrequest_max_retries = 0\nstream_max_retries = 0\nstream_idle_timeout_ms = 10000\n`,
    );
    const client = new AcpClient(
      agent === "claude" ? "/opt/catch-acp/claude-agent-acp" : "node",
      agent === "claude" ? [] : ["/opt/catch-acp/codex.mjs"],
      project,
      env,
    );
    try {
      const init = await client.request("initialize", {
        protocolVersion: 2,
        info: { name: "catch-format", version: "1" },
        capabilities: { elicitation: { form: {} } },
      });
      if (init.protocolVersion !== 2) throw new Error(`${agent} did not negotiate ACP v2`);
      const created = await client.request("session/new", { cwd: project, mcpServers: [] });
      // The adapter's title generator is separate model work, outside this insertion/reply probe.
      await client.request("session/set_title", {
        sessionId: created.sessionId,
        title: "Catch offline receipt recording",
      });
      const start = client.updates.length;
      const params = {
        sessionId: created.sessionId,
        prompt: [{ type: "text", text: marker }],
        idempotencyKey: "e8704b7f-e957-4df3-afc3-b87982d828ae",
      };
      const inserted = await client.request("session/prompt", params);
      if (typeof inserted.messageId !== "string" || !inserted.messageId)
        throw new Error(`${agent} did not return an insertion ID`);
      const updates = await client.idle(created.sessionId, start);
      if (!updates.some((n) => n.params.update?.state === "running"))
        throw new Error(`${agent} did not report foreground work`);
      if (!replyText(updates).includes(reply)) throw new Error(`${agent} lost the model reply`);
      const repeated = await client.request("session/prompt", params);
      if (repeated.messageId !== inserted.messageId)
        throw new Error(`${agent} duplicated an idempotent input`);
      await client.request("session/close", { sessionId: created.sessionId });
      await verifyReplay(client, created.sessionId, project, reply);
      if (reportsUnknownActivity(client.updates, created.sessionId))
        throw new Error(
          `${agent} reported unknown foreground activity for the conversation's session, which native chat cannot show yet: see docs/agent-format-drift.md`,
        );
      model.verify();
      const source = agent === "claude" ? join(claude, "projects") : join(codex, "sessions");
      const rows = await records(source);
      const canonical = rows.filter((row) => row.type === "event_msg");
      await writeFile(
        `/recordings/acp-native-facts-${agent}.json`,
        JSON.stringify(
          {
            userMessages: canonical.filter((row) => row.payload?.type === "user_message").length,
            completedUserItems: canonical.filter(
              (row) => row.payload?.type === "item_completed" && row.payload.item?.type === "UserMessage",
            ).length,
            eventClientMatches: canonical.filter((row) => row.payload?.client_id === inserted.messageId)
              .length,
            itemClientMatches: canonical.filter((row) => row.payload?.item?.client_id === inserted.messageId)
              .length,
          },
          null,
          2,
        ) + "\n",
      );
      const native = rows.filter((row) =>
        agent === "claude"
          ? row.type === "user" && row.uuid === inserted.messageId
          : row.type === "event_msg" &&
            ((row.payload?.type === "user_message" && row.payload.client_id === inserted.messageId) ||
              (row.payload?.type === "item_completed" &&
                row.payload.item?.type === "UserMessage" &&
                row.payload.item.client_id === inserted.messageId)),
      );
      if (native.length !== 1) throw new Error(`${agent} insertion ID absent/ambiguous in native records`);
      const destination = `/recordings/acp-${agent}`;
      await cp(source, destination, { recursive: true });
      output[agent] = {
        sessionId: created.sessionId,
        messageId: inserted.messageId,
        native: native[0],
        updates,
      };
    } finally {
      await writeFile(
        `/recordings/acp-debug-${agent}.json`,
        JSON.stringify({ ...client.diagnostics(), model: model.trace }, null, 2) + "\n",
      );
      await client.close();
      await model.close();
    }
  }
  await writeFile("/recordings/acp-receipts.json", JSON.stringify(output, null, 2) + "\n");
}
