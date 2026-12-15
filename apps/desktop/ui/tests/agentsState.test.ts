import { describe, expect, it } from "vitest";

import type { SyncState } from "../src/api";
import { agentsState, agentStatus, healthRead } from "../src/app/agentsState";
import { failedSync, testData } from "./fixture";

// The development data has a Codex directory Catch could not read.
const unreadable = healthRead({ data: testData.sources, error: null }, "zh");
const readable = healthRead(
  { data: testData.sources.map((source) => ({ ...source, unreadable: [] })), error: null },
  "zh",
);
const notRead = healthRead({ data: undefined, error: null }, "zh");
const synced: SyncState = { state: "synced", at: 1 };
const unreadProjects = {
  path: "projects",
  agent: "claude-code",
  agents: ["claude-code"],
  problem: { code: "system" as const, detail: "Permission denied" },
  count: 1,
  quarantined: false,
  retried: true,
};

describe("how the Agents stand", () => {
  it("says a read is running or waits for catch sync before judging what the sources say", () => {
    expect(agentsState({ state: "importing", done: 120, total: 480 }, unreadable)).toEqual({
      kind: "reading",
      files: { done: 120, total: 480 },
    });
    expect(agentsState({ state: "starting" }, notRead)).toEqual({ kind: "reading", files: null });
    expect(agentsState({ state: "reindexing", done: 37, total: 3597 }, unreadable)).toEqual({
      kind: "reindexing",
      files: { done: 37, total: 3597 },
    });
    expect(agentsState({ state: "waiting_for_writer" }, readable)).toEqual({ kind: "waiting" });
    expect(agentsState({ state: "waiting_for_writer" }, unreadable)).toEqual({ kind: "waiting" });
  });

  it("says the sources' health could not be read, unless nothing is there to read yet", () => {
    const locked = {
      kind: "store",
      reason: { code: "system", detail: "database is locked" },
      retryable: true,
    };
    const failed = healthRead({ data: undefined, error: locked }, "zh");
    expect(failed).toEqual({
      sources: undefined,
      problem: "Catch 读写自己的数据时出错。请重试；如果一直出错，请重新打开 Catch。",
    });
    expect(agentsState(synced, failed)).toEqual({ kind: "healthFailed" });
    // A failed refresh keeps the statuses read last, but they no longer tell how things stand.
    const stale = healthRead({ data: readable.sources, error: locked }, "zh");
    expect(agentsState(synced, stale)).toEqual({ kind: "healthFailed" });
    expect(agentsState({ state: "waiting_for_writer" }, stale)).toEqual({ kind: "waiting" });
    // Before the first sync finishes there is nothing to read yet.
    const first = healthRead({ data: undefined, error: { kind: "no_data_yet" } }, "zh");
    expect(agentsState(synced, first)).toEqual({ kind: "unknown" });
  });

  it("draws no conclusion before both the sync and the sources are known", () => {
    expect(agentsState(undefined, readable)).toEqual({ kind: "unknown" });
    expect(agentsState(synced, notRead)).toEqual({ kind: "unknown" });
  });

  it("shows a failed sync before per-source health, and keeps unreadable record counts for partial syncs", () => {
    const failed: SyncState = failedSync("disk full");
    const missed: SyncState = { state: "synced_with_errors", at: 1, unread: unreadProjects };
    expect(agentsState(failed, unreadable)).toEqual({ kind: "failed" });
    expect(agentsState(failed, notRead)).toEqual({ kind: "failed" });
    expect(agentsState(missed, unreadable)).toEqual({ kind: "attention", count: 1 });
    expect(agentsState(missed, readable)).toEqual({ kind: "incomplete" });
    expect(agentsState(failed, readable)).toEqual({ kind: "failed" });
    expect(agentsState(synced, readable)).toEqual({ kind: "synced" });
  });
});

describe("how one Agent stands", () => {
  const claude = { ...testData.sources[0]!, sessions: 4, last_synced: 1, unreadable: [] };

  it("is synced only once a sync read all of its files in this run, and none has failed since", () => {
    expect(agentStatus(claude, synced)).toEqual({ kind: "synced" });
    expect(agentStatus({ ...claude, sessions: 0 }, synced)).toEqual({ kind: "noConversations" });
    // Read in full by an earlier run, while catch sync holds the store: Catch cannot sync, so the
    // row says when the Agent was last read in full, and one never read in full says so as before.
    const waiting: SyncState = { state: "waiting_for_writer" };
    const fromEarlierRun = { ...claude, last_synced: null, last_complete_sync: 1 };
    expect(agentStatus(fromEarlierRun, waiting)).toEqual({ kind: "lastSynced", at: 1 });
    expect(agentStatus({ ...fromEarlierRun, last_complete_sync: null }, waiting)).toEqual({
      kind: "notSynced",
    });
    // Read in full once, but the latest sync failed.
    expect(agentStatus(claude, failedSync("disk full"))).toEqual({
      kind: "notSynced",
    });
  });

  it("says what it could not read before anything else", () => {
    const place = {
      path: "/Users/dev/.codex/sessions/2026/11",
      problem: { code: "system" as const, detail: "Permission denied (os error 13)" },
      permission_denied: true,
    };
    expect(agentStatus({ ...claude, last_synced: null, unreadable: [place] }, synced)).toEqual({
      kind: "unreadable",
      count: 1,
    });
  });
});
