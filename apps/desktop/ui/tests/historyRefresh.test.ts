import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { expect, it, vi } from "vitest";
import type {
  ChatHistory_Serialize as ChatHistory,
  ChatHistoryResponse_Serialize as ChatHistoryResponse,
} from "@catch/bindings";
import { historyRefresh } from "../src/api/history-refresh";
import { chatHistoryQuery } from "../src/queries/chat";
import { testData } from "./fixture";
import { createFakeApi } from "./support/fakeApi";

const history = (id: string): ChatHistory => ({
  agent: "codex",
  session_id: id,
  cwd: null,
  branches: [],
  archived: false,
  source_available: true,
  entries: [],
  notice: null,
});
const changed = (id: string, revision = id): ChatHistoryResponse => ({
  kind: "changed",
  revision,
  history: history(id),
});
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

it("reuses the exact history on unchanged IPC and scopes revisions to session and branch", async () => {
  const read = vi
    .fn<Parameters<typeof historyRefresh>[0]>()
    .mockResolvedValueOnce(changed("s"))
    .mockResolvedValueOnce({ kind: "unchanged" })
    .mockResolvedValueOnce(changed("s", "branch"));
  const load = historyRefresh(read);
  const first = await load("codex", "s");
  expect(await load("codex", "s")).toBe(first);
  expect(read.mock.calls[1]).toEqual(["codex", "s", null, "s"]);
  await load("codex", "s", "child");
  expect(read.mock.calls[2]).toEqual(["codex", "s", "child", null]);
});

it("late IPC completion does not replace the newer revision", async () => {
  const old = deferred<ChatHistoryResponse>();
  const read = vi
    .fn<Parameters<typeof historyRefresh>[0]>()
    .mockReturnValueOnce(old.promise)
    .mockResolvedValueOnce(changed("new"))
    .mockResolvedValueOnce({ kind: "unchanged" });
  const load = historyRefresh(read);
  const pending = load("codex", "old");
  const fresh = await load("codex", "new");
  old.resolve(changed("old"));
  await pending;
  expect(await load("codex", "new")).toBe(fresh);
  expect(read.mock.calls[2]?.[3]).toBe("new");
});

it("switching conversations and invalidating an in-flight read cannot overwrite the visible conversation", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const old = deferred<ChatHistory>();
  const api = createFakeApi(testData);
  api.chatHistory = vi
    .fn<typeof api.chatHistory>()
    .mockReturnValueOnce(old.promise)
    .mockResolvedValue(history("new"));
  const observer = new QueryObserver(client, chatHistoryQuery(api, "codex", "old", undefined));
  const unsubscribe = observer.subscribe(() => {});
  observer.setOptions(chatHistoryQuery(api, "codex", "new", undefined));
  await observer.refetch();
  expect(observer.getCurrentResult().data?.session_id).toBe("new");
  await client.invalidateQueries({ queryKey: ["chat-history"] });
  old.resolve(history("old"));
  await Promise.resolve();
  expect(observer.getCurrentResult().data?.session_id).toBe("new");
  unsubscribe();
  client.clear();
});

it("returning to an earlier conversation sends its revision while the query cache still holds it", async () => {
  const read = vi
    .fn<Parameters<typeof historyRefresh>[0]>()
    .mockResolvedValueOnce(changed("a"))
    .mockResolvedValueOnce(changed("b"))
    .mockResolvedValueOnce({ kind: "unchanged" });
  const load = historyRefresh(read);
  const first = await load("codex", "a");
  await load("codex", "b");
  expect(await load("codex", "a")).toBe(first);
  expect(read.mock.calls[2]).toEqual(["codex", "a", null, "a"]);
});

it("keeps the revision baseline identical to the history retained after a changed query refetch", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const next = { ...history("a"), archived: true };
  const read = vi
    .fn<Parameters<typeof historyRefresh>[0]>()
    .mockResolvedValueOnce(changed("a"))
    .mockResolvedValueOnce({ kind: "changed", revision: "updated", history: next })
    .mockResolvedValueOnce({ kind: "unchanged" });
  const api = createFakeApi(testData);
  api.chatHistory = historyRefresh(read);
  const query = chatHistoryQuery(api, "codex", "a", undefined);
  try {
    await client.fetchQuery(query);
    await client.fetchQuery(query);
    // Root identity is the lifetime contract: the cache must own the WeakRef target.
    expect(client.getQueryData(query.queryKey)).toBe(next);
    expect(await client.fetchQuery(query)).toBe(next);
    expect(read.mock.calls[2]?.[3]).toBe("updated");
  } finally {
    client.clear();
  }
});

it("keeps an unchanged revisit ahead of the least recently used revision", async () => {
  const retained: ChatHistory[] = [];
  const read = vi.fn<Parameters<typeof historyRefresh>[0]>(async (_agent, id, _branch, revision) => {
    if (revision !== null) return { kind: "unchanged" };
    const value = history(id);
    retained.push(value);
    return { kind: "changed", revision: id, history: value };
  });
  const load = historyRefresh(read);
  for (let index = 0; index < 32; index++) await load("codex", String(index));
  await load("codex", "0");
  await load("codex", "32");
  expect(await load("codex", "0")).toBe(retained[0]);
  expect(read.mock.lastCall?.[3]).toBe("0");
  await load("codex", "1");
  expect(read.mock.lastCall?.[3]).toBeNull();
});

it("a late unchanged response cannot replace a newer baseline for the same conversation", async () => {
  const old = deferred<ChatHistoryResponse>();
  const read = vi
    .fn<Parameters<typeof historyRefresh>[0]>()
    .mockResolvedValueOnce(changed("a"))
    .mockReturnValueOnce(old.promise)
    .mockResolvedValueOnce(changed("a", "new"))
    .mockResolvedValueOnce({ kind: "unchanged" });
  const load = historyRefresh(read);
  await load("codex", "a");
  const pending = load("codex", "a");
  const fresh = await load("codex", "a");
  old.resolve({ kind: "unchanged" });
  await pending;
  expect(await load("codex", "a")).toBe(fresh);
  expect(read.mock.lastCall?.[3]).toBe("new");
});
