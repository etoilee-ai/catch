import { act, cleanup, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { syncWrote, testData } from "./fixture";
import { renderApp } from "./renderApp";
import { createFakeApi, type FakeData } from "./support/fakeApi";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it("keeps cached artifact counts when their refresh fails", async () => {
  const api = createFakeApi(testData);
  const listArtifacts = vi.spyOn(api, "listArtifacts");
  renderApp(testData, "zh", api);
  await screen.findAllByText(/份资料/);
  const counts = screen.getAllByText(/份资料/).map((node) => node.textContent);
  listArtifacts.mockRejectedValue({ kind: "failed", message: "artifact read failed" });
  act(() => api.announce(syncWrote));
  await screen.findByText(/读不到资料/);
  expect(screen.getAllByText(/份资料/).map((node) => node.textContent)).toEqual(counts);
});

it("does not call unread activity earlier or keep spinning after its first read fails", async () => {
  renderApp(
    testData,
    "zh",
    createFakeApi(testData, {
      sessionActivity: async () => {
        throw { kind: "failed", message: "activity read failed" };
      },
    }),
  );
  await screen.findByText("登录页在 Safari 上白屏，帮我查一下原因。");
  await screen.findByRole("alert");
  expect(screen.queryAllByText("← 更早")).toHaveLength(0);
  expect(document.querySelector(".timeline-reading")).toBeNull();
});

it("keeps a cached timeline when its refresh fails", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 10, 17, 12));
  const first = testData.sessions[0]!;
  const data: FakeData = {
    ...testData,
    sessionSpans: [
      {
        agent: first.agent,
        session_id: first.session_id,
        spans: [{ start: Date.now() - 60_000, end: Date.now() }],
      },
    ],
  };
  const api = createFakeApi(data);
  const sessionActivity = vi.spyOn(api, "sessionActivity");
  renderApp(data, "zh", api);
  await waitFor(() => expect(document.querySelector(".timeline-capsule")).not.toBeNull());
  sessionActivity.mockRejectedValue({ kind: "failed", message: "activity refresh failed" });
  act(() => api.announce(syncWrote));
  await screen.findByRole("alert");
  expect(document.querySelector(".timeline-capsule")).not.toBeNull();
  expect(document.querySelector(".timeline-reading")).toBeNull();
});
