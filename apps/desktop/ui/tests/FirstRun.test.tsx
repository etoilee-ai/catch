import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";

import { syncWrote, testData } from "./fixture";
import { renderApp } from "./renderApp";
import { createFakeApi, type FakeData } from "./support/fakeApi";
import { expectTechnicalDetails } from "./support/technicalDetails";

afterEach(cleanup);

const unreadable = (reason: string) => ({
  path: "/Users/dev/.claude/projects",
  agent: "claude-code",
  agents: ["claude-code"],
  problem: { code: "system" as const, detail: reason },
  count: 1,
  quarantined: false,
  retried: true,
});

it("keeps the source list and recheck action when the first sync reports an unreadable source", async () => {
  const reason = "Permission denied (os error 13)";
  const data: FakeData = {
    ...testData,
    projects: [],
    sessions: [],
    sync: { state: "synced_with_errors", at: null, unread: unreadable(reason) },
    locations: testData.locations.map((location) =>
      location.agent === "claude-code"
        ? { ...location, status: { kind: "unreadable", reason, permission_denied: true } }
        : location,
    ),
  };
  renderApp(
    data,
    "zh",
    createFakeApi(data, {
      // As the shell answers an empty list read after a sync that missed sources.
      listProjects: () => Promise.reject({ kind: "sources_unread", unread: unreadable(reason) }),
    }),
  );
  expect(await screen.findByText("Claude Code 有 1 处读不了，已读到的会话照常显示。")).toBeTruthy();
  const places = await screen.findByRole("list", { name: "Catch 读取的位置" });
  expect(within(places).getByText("无读取权限")).toBeTruthy();
  expectTechnicalDetails(reason, places);
  expect(within(places).getByText("找到了")).toBeTruthy();
  expect(screen.queryByRole("heading", { name: "还没有找到对话" })).toBeNull();

  data.locations = testData.locations;
  fireEvent.click(screen.getByRole("button", { name: "重新检查" }));
  await waitFor(() => expect(within(places).getAllByText("找到了")).toHaveLength(2));
});

it("retries the incomplete import when rechecking readable source directories", async () => {
  const reason = "Cannot read rollout.jsonl: Permission denied";
  const data: FakeData = {
    ...testData,
    projects: [],
    sessions: [],
    sync: { state: "synced_with_errors", at: null, unread: unreadable(reason) },
  };
  const api = createFakeApi(data, {
    // As the shell answers an empty list read after a sync that missed sources.
    listProjects: () => Promise.reject({ kind: "sources_unread", unread: unreadable(reason) }),
  });
  renderApp(data, "zh", api);
  const places = await screen.findByRole("list", { name: "Catch 读取的位置" });
  expect(within(places).getAllByText("找到了")).toHaveLength(2);
  fireEvent.click(screen.getByRole("button", { name: "重新检查" }));
  await waitFor(() => expect(api.callsOf("retrySync")).toHaveLength(1));
});

it("keeps archived conversations visible when their count cannot be refreshed", async () => {
  const [session] = testData.sessions;
  if (session === undefined) throw new Error("the development data has sessions");
  const prompt = "已经归档的首次对话";
  const archived = { ...session, archived: true, first_prompt: prompt };
  let fail = false;
  let failedRefreshes = 0;
  // As the engine lists them: the only conversation is archived, so no project shows.
  const data: FakeData = {
    ...testData,
    projects: [],
    sessions: [archived],
    sessionPage: (project, _agent, wantArchived, limit) => {
      if (fail && project === null && wantArchived && limit === 1) {
        failedRefreshes += 1;
        return Promise.reject({ kind: "failed", message: "database is locked" });
      }
      return wantArchived ? { sessions: [archived], total: 1 } : { sessions: [], total: 0 };
    },
  };
  const api = createFakeApi(data);
  renderApp(data, "zh", api);
  fireEvent.click(await screen.findByRole("checkbox", { name: "显示已归档" }));
  expect(await screen.findByText(prompt)).toBeTruthy();

  fail = true;
  await act(async () => {
    api.announce(syncWrote);
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(failedRefreshes).toBe(1);
  expect(screen.getByRole("checkbox", { name: "显示已归档" })).toHaveProperty("checked", true);
  expect(screen.getByText(prompt)).toBeTruthy();
});
