import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { testData } from "./fixture";
import { renderApp } from "./renderApp";

vi.mock(
  "../src/features/projects/conversation/useTranscriptVirtualizer",
  () => import("./support/virtualizer"),
);
afterEach(cleanup);

it("keeps a title-only result, highlights its Unicode title, and hides the body count", async () => {
  const session = { ...testData.sessions[0]!, source_title: "😀 PR322 测试" };
  renderApp({
    ...testData,
    sessions: [session],
    searchConversations: [{ session, matches: 0, title_highlights: [[8, 10] as [number, number]] }],
  });
  fireEvent.change(await screen.findByRole("searchbox", { name: "搜索对话" }), {
    target: { value: "测试" },
  });
  const row = await screen.findByRole("button", { name: /^😀 PR322/ });
  expect(row.querySelector("mark")?.textContent).toBe("测试");
  expect(row.querySelector(".tree-hits")).toBeNull();
  fireEvent.click(row);
  const pane = await screen.findByRole("region", { name: "对话" });
  await waitFor(() => expect(pane.querySelector("[data-prompt-target]")).toBeNull());
  fireEvent.change(screen.getByRole("searchbox", { name: "搜索对话" }), { target: { value: "" } });
  await waitFor(() => expect(row.querySelector("mark")).toBeNull());
});

it("shows only body matches beside a highlighted title and locates the input", async () => {
  const session = { ...testData.sessions[0]!, source_title: "475 回归" };
  const text = "检查 475 回归";
  const entry = (id: string) => ({
    id,
    kind: "user" as const,
    text,
    title: "",
    at: 100,
    paths: [],
    status: "",
    detail_bytes: 0,
    unavailable_bytes: 0,
  });
  renderApp({
    ...testData,
    sessions: [session],
    searchConversations: [
      {
        session,
        matches: 2,
        title_highlights: [[0, 3] as [number, number]],
        source: { record_id: "1/3", text },
      },
    ],
    histories: [
      {
        agent: session.agent,
        session_id: session.session_id,
        cwd: session.cwd,
        source_available: true,
        entries: [entry("1/2/0"), entry("1/3/0")],
        notice: null,
      },
    ],
  });
  fireEvent.change(await screen.findByRole("searchbox", { name: "搜索对话" }), {
    target: { value: "475" },
  });
  const row = await screen.findByRole("button", { name: /475 回归.*2 处/ });
  expect(row.querySelector("mark")?.textContent).toBe("475");
  fireEvent.click(row);
  const pane = await screen.findByRole("region", { name: "对话" });
  await waitFor(() =>
    expect(pane.querySelector("[data-prompt-target]")?.getAttribute("data-index")).toBe("1"),
  );
});
