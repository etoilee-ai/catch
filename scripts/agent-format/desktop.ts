import { StdioClient } from "./acp-client.ts";

/** Exercise the desktop's paginated rollout writer with the same isolated model as the CLI. */
export async function desktopTurn(project: string, env: Record<string, string>, prompt: string) {
  const client = new StdioClient("codex", ["app-server"], project, env);
  try {
    await client.request("initialize", {
      clientInfo: { name: "catch_format", version: "1" },
      capabilities: { experimentalApi: true },
    });
    client.notify("initialized");
    const { thread } = await client.request("thread/start", { cwd: project, historyMode: "paginated" });
    if (!thread?.id || thread.historyMode !== "paginated")
      throw new Error("Codex app-server did not start a paginated thread");
    const threadId: string = thread.id;
    const { turn } = await client.request("turn/start", {
      threadId,
      input: [{ type: "text", text: prompt }],
    });
    const completed = await client.waitForUpdate(
      (event) =>
        event.method === "turn/completed" &&
        event.params?.threadId === threadId &&
        event.params.turn?.id === turn.id,
    );
    if (completed.params.turn.status !== "completed")
      throw new Error("Codex app-server did not complete the desktop turn");
    await client.request("thread/unsubscribe", { threadId });
    return threadId;
  } finally {
    await client.close();
  }
}
