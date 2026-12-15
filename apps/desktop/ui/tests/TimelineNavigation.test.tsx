import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { testData } from "./fixture";
import { openProject, renderApp } from "./renderApp";
import { createFakeApi } from "./support/fakeApi";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it("locates an older conversation without opening it, keeps its span and returns to today", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 11, 9, 12));
  const at = new Date(2026, 10, 17, 22, 30).getTime();
  const session = { ...testData.sessions[0]!, started_at: at - 60_000, updated_at: at };
  const data = {
    ...testData,
    sessions: [session],
    sessionSpans: (since: number) =>
      since > at
        ? []
        : [
            {
              agent: session.agent,
              session_id: session.session_id,
              spans: [{ start: at - 60_000, end: at }],
            },
          ],
  };
  const api = createFakeApi(data);
  renderApp(data, "zh", api);
  await openProject("storefront");
  const title = await screen.findByRole("button", { name: /^登录页在 Safari/ });
  const row = title.closest("li")!;
  const locate = await within(row).findByRole("button", { name: /定位到.*会话/ });
  fireEvent.click(locate);
  await waitFor(() => expect(row.querySelector(".timeline-capsule")).not.toBeNull());
  expect(row.getAttribute("data-located")).toBe("true");
  expect(document.activeElement).toBe(title);
  expect(screen.queryByRole("button", { name: "关闭，回到时间轴" })).toBeNull();
  expect(screen.getByRole("radio", { name: "7 天" }).getAttribute("aria-checked")).toBe("true");
  const since = api.callsOf("sessionActivity").at(-1)![0];
  expect(since).toBeLessThanOrEqual(at);
  expect(api.callsOf("sessionActivity").at(-1)).toEqual([
    new Date(2026, 10, 11).getTime(),
    new Date(2026, 10, 18).getTime(),
    session.project_id,
  ]);
  for (const range of ["日", "3 天", "7 天"]) {
    fireEvent.click(screen.getByRole("radio", { name: range }));
    expect(row.querySelector(".timeline-capsule")).not.toBeNull();
  }
  fireEvent.click(screen.getByRole("button", { name: "回到今天" }));
  expect(screen.getByRole("radio", { name: "近 7 天" }).getAttribute("aria-checked")).toBe("true");
  expect(row.hasAttribute("data-located")).toBe(false);
  expect(await within(row).findByRole("button", { name: /定位到.*会话/ })).toBeTruthy();
});

it("keeps a conversation without a recorded time as text", async () => {
  const updated_at = null;
  const data = { ...testData, sessions: [{ ...testData.sessions[0]!, updated_at }], sessionSpans: [] };
  renderApp(data);
  const title = await screen.findByRole("button", { name: /^登录页在 Safari/ });
  const row = title.closest("li")!;
  expect(await within(row).findByText("没有可定位的活动时间")).toBeTruthy();
  expect(within(row).queryByRole("button", { name: /定位到.*会话/ })).toBeNull();
});

it("keeps expanded pagination and search while locating, then exposes later conversations correctly", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 11, 9, 12));
  const at = new Date(2026, 10, 17, 22, 30).getTime();
  const sessions = Array.from({ length: 60 }, (_, index) => ({
    ...testData.sessions[0]!,
    session_id: `older-${index}`,
    first_prompt: `历史对话 ${index}`,
    started_at: at - 60_000,
    updated_at: at,
  }));
  const newer = {
    ...testData.sessions[0]!,
    session_id: "newer",
    first_prompt: "今天的对话",
    updated_at: Date.now(),
  };
  const oldest = sessions.at(-1)!;
  const data = {
    ...testData,
    sessions: [newer, ...sessions],
    sessionSpans: (since: number) =>
      since > at
        ? []
        : sessions.map((session) => ({
            agent: session.agent,
            session_id: session.session_id,
            spans: [{ start: at - 60_000, end: at }],
          })),
    searchConversations: [{ session: oldest, matches: 3 }],
  };
  const api = createFakeApi(data);
  renderApp(data, "zh", api);
  await openProject("storefront");
  fireEvent.click(await screen.findByRole("button", { name: /显示更早的对话/ }));
  expect(await screen.findByText("历史对话 59")).toBeTruthy();
  const reads = api.callsOf("listSessions").length;
  const search = screen.getByRole("searchbox", { name: "搜索对话" });
  fireEvent.change(search, { target: { value: "历史" } });
  const row = (await screen.findByText("3 处")).closest("li")!;
  fireEvent.click(await within(row).findByRole("button", { name: /定位到.*会话/ }));
  await waitFor(() => expect(row.querySelector(".timeline-capsule[data-located]")).not.toBeNull());
  expect(search).toHaveProperty("value", "历史");
  fireEvent.change(search, { target: { value: "" } });
  expect(await screen.findByText("历史对话 59")).toBeTruthy();
  const newRow = screen.getByText("今天的对话").closest("li")!;
  expect(await within(newRow).findByRole("button", { name: /定位到.*会话/ })).toHaveProperty(
    "textContent",
    "更晚 →",
  );
  expect(api.callsOf("listSessions").length).toBe(reads);
  fireEvent.click(screen.getByRole("button", { name: "回到今天" }));
  expect(screen.getByText("历史对话 59")).toBeTruthy();
  expect(api.callsOf("listSessions").length).toBe(reads);
});
