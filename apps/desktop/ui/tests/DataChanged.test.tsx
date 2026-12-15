import { QueryClient, QueryObserver, type QueryKey } from "@tanstack/react-query";
import { act, cleanup, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Api, Changes } from "../src/api";
import { syncStateQuery } from "../src/queries/app";
import { artifactPreviewQuery } from "../src/queries/artifacts";
import { refreshAfter, writeAndWaitForReads } from "../src/queries/changes";
import { chatHistoryQuery } from "../src/queries/chat";
import { searchQuery } from "../src/queries/search";
import { projectsQuery } from "../src/queries/projects";
import { syncWrote, testData } from "./fixture";
import { renderApp } from "./renderApp";
import { createFakeApi } from "./support/fakeApi";

afterEach(cleanup);

const syncOnly: Changes = { ...syncWrote, data: false };

/** Reads that count how often each ran; `projects` fails as before the first sync. */
function countingApi() {
  const reads = { preview: 0, history: 0, sync: 0, projects: 0 };
  const api = {
    previewArtifact: async () => (reads.preview++, { kind: "text", text: "笔记", truncated: false }),
    chatHistory: async () => (reads.history++, { entries: [], branches: [] }),
    syncState: async () => (reads.sync++, { state: "synced", at: 1 }),
    listProjects: async () => {
      reads.projects++;
      throw { kind: "no_data_yet" };
    },
  } as unknown as Api;
  return { api, reads };
}

/** Keeps a query mounted, as a page showing it does, and waits for its first read to settle. */
async function show(client: QueryClient, options: { queryKey: QueryKey }) {
  const observer = new QueryObserver(client, { ...options, retry: false });
  observer.subscribe(() => {});
  await client.refetchQueries({ queryKey: options.queryKey }).catch(() => {});
}

describe("DataChanged", () => {
  it("reads a preview and a conversation again only when data changed, and failed reads on any change", async () => {
    const { api, reads } = countingApi();
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    await show(client, artifactPreviewQuery(api, "/Users/dev/work/notes.md"));
    await show(client, chatHistoryQuery(api, "claude-code", "s1", undefined));
    await show(client, syncStateQuery(api));
    await show(client, projectsQuery(api));
    const before = { ...reads };

    // A sync that only moved on, or finished without writing anything.
    await refreshAfter(client, syncOnly);
    expect(reads.preview).toBe(before.preview);
    expect(reads.history).toBe(before.history);
    expect(reads.sync).toBe(before.sync + 1);
    // What the first sync's end clears is read again whatever it wrote.
    expect(reads.projects).toBe(before.projects + 1);

    await refreshAfter(client, { ...syncOnly, sync: false, edits: true });
    expect(reads.preview).toBe(before.preview);
    expect(reads.history).toBe(before.history);
    expect(reads.projects).toBe(before.projects + 2);

    await refreshAfter(client, syncWrote);
    expect(reads.preview).toBe(before.preview + 1);
    expect(reads.history).toBe(before.history + 1);
    expect(reads.projects).toBe(before.projects + 3);
    client.clear();
  });

  it("refreshes body search without reconverting previews or reloading projects", async () => {
    const notes = "/Users/dev/work/notes.md";
    const api = createFakeApi({
      ...testData,
      previews: { [notes]: { kind: "text", text: "笔记", truncated: false } },
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    await show(client, searchQuery(api, "检索", true));
    await show(client, artifactPreviewQuery(api, notes));
    await show(client, projectsQuery(api));
    const count = () =>
      [api.callsOf("search"), api.callsOf("previewArtifact"), api.callsOf("listProjects")].map(
        (calls) => calls.length,
      );
    const before = count();
    await refreshAfter(client, { ...syncOnly, sync: false, bodies: true });
    expect(count()).toEqual([before[0]! + 1, before[1], before[2]]);
    expect(api.callsOf("search").at(-1)).toEqual(["检索", true]);
    client.clear();
  });

  it("recovers a missing receipt only after success and waits for the replacement read", async () => {
    vi.useFakeTimers();
    const client = new QueryClient();
    try {
      const api = createFakeApi(testData);
      const list = vi.spyOn(api, "listProjects");
      await show(client, projectsQuery(api));
      list.mockClear();
      let releaseRead!: () => void;
      list.mockImplementationOnce(() => new Promise((resolve) => (releaseRead = () => resolve([]))));
      let confirm!: () => void;
      const write = vi.fn<() => Promise<string>>(
        () => new Promise<string>((resolve) => (confirm = () => resolve("saved"))),
      );
      const finished = vi.fn<(value: string) => void>();
      const saving = writeAndWaitForReads(client, write).then(finished);
      await vi.advanceTimersByTimeAsync(20_000);
      expect(list).not.toHaveBeenCalled();
      confirm();
      await vi.advanceTimersByTimeAsync(10_000);
      expect(list).toHaveBeenCalledTimes(1);
      expect(finished).not.toHaveBeenCalled();
      releaseRead();
      await saving;
      expect(finished).toHaveBeenCalledWith("saved");
      expect(write).toHaveBeenCalledTimes(1);
    } finally {
      client.clear();
      vi.useRealTimers();
    }
  });

  it("waits for the batch that wrote each concurrent edit", async () => {
    const client = new QueryClient();
    const edit = { ...syncOnly, sync: false, edits: true };
    const receipts: string[] = [];
    const save = () =>
      writeAndWaitForReads(client, async (receipt) => {
        receipts.push(receipt);
      });
    const first = save();
    const laterDone = vi.fn<() => void>();
    const later = save().then(laterDone);
    expect(receipts[0]).not.toBe(receipts[1]);
    await refreshAfter(client, edit, receipts.slice(0, 1));
    await first;
    expect(laterDone).not.toHaveBeenCalled();
    await refreshAfter(client, edit, receipts.slice(1));
    await later;
    expect(laterDone).toHaveBeenCalledOnce();
  });

  it("reaches the app: a sync state alone does not read the projects again", async () => {
    const api = createFakeApi(testData);
    const projectReads = () => api.callsOf("listProjects").length;
    renderApp(testData, "zh", api);
    expect(await screen.findByRole("heading", { name: "全部项目" })).toBeTruthy();
    const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    await settle();
    const read = projectReads();

    api.announce(syncOnly);
    await settle();
    expect(projectReads()).toBe(read);

    api.announce(syncWrote);
    await settle();
    expect(projectReads()).toBe(read + 1);
  });
});
