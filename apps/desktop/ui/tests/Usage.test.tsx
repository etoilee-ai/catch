import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import type { UiUsage } from "../src/api";
import { newlyOpenedConversation } from "../src/app/usage";
import { highlights, searchResults, testData } from "./fixture";
import { renderApp } from "./renderApp";
import { createFakeApi, type FakeData } from "./support/fakeApi";

afterEach(cleanup);

const readable = { ...testData, sources: testData.sources.map((source) => ({ ...source, unreadable: [] })) };

/** The engine's answer to "safari": what the user said in s1, its first words. */
function saidSafari(): FakeData["search"] {
  const session = testData.sessions.find((each) => each.session_id === "s1")!;
  const snippet = session.first_prompt!;
  return searchResults({
    prompts: [{ session, snippet, highlights: highlights(snippet, "safari"), at: session.started_at }],
  });
}

describe("usage the UI reports", () => {
  it("reports a search result's rank and the conversation it opened, from search", async () => {
    const tracked: UiUsage[] = [];
    const data: FakeData = { ...readable, tracked, search: saidSafari() };
    const api = createFakeApi(data);
    renderApp(data, "zh", api);
    fireEvent.click(screen.getByRole("button", { name: "搜索" }));
    fireEvent.change(screen.getByRole("searchbox", { name: "搜索内容" }), { target: { value: "safari" } });
    const said = await screen.findByRole("list", { name: "你说过的话" });
    fireEvent.click(within(said).getAllByRole("button")[0]!);
    await waitFor(() => expect(tracked).toHaveLength(2));
    expect(tracked[0]).toEqual({ event: "search_result_opened", rank: 1 });
    expect(tracked[1]).toMatchObject({ event: "conversation_opened", from: "search" });
    expect(api.callsOf("search").at(-1)?.[0]).toBe("safari");
  });

  it("reports context put on the clipboard, and only once it is there", async () => {
    const tracked: UiUsage[] = [];
    const clipboard: string[] = [];
    const today = { markdown: "# 今天的对话\n\n- storefront：登录页在 Safari 上白屏", masked: 0 };
    const data: FakeData = {
      ...testData,
      tracked,
      clipboard,
      todayConversations: today,
      projectActivity: [
        {
          project_id: testData.projects[0]!.id,
          agents: [{ agent: "claude-code", by_span: [1], conversations: 1, in_spans: 1 }],
        },
      ],
    };
    renderApp(data, "zh", createFakeApi(data, { markdownLibrary: async () => "/library" }), "home");
    fireEvent.click(await screen.findByRole("button", { name: "阅读今天的对话" }));
    fireEvent.click(await screen.findByRole("button", { name: "今日会话操作" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "复制今天的对话清单" }));
    await screen.findByText(/^已打码/);
    expect(clipboard).toEqual([today.markdown]);
    expect(tracked).toEqual([{ event: "context_copied", what: "today" }]);
  });

  it("counts a conversation once, not again when its connection learns the session", () => {
    const place = (sessionId: string) =>
      ({
        page: "projects",
        projectId: "p",
        open: { kind: "conversation", agent: "codex", sessionId },
      }) as const;
    expect(newlyOpenedConversation(null, place("s1"))).toEqual({ agent: "codex" });
    expect(newlyOpenedConversation(place("s1"), place("s1"))).toBeNull();
    expect(newlyOpenedConversation(place("s1"), place("s2"))).toEqual({ agent: "codex" });
    expect(newlyOpenedConversation(null, place(""))).toBeNull();
    expect(newlyOpenedConversation(null, { page: "projects", projectId: null })).toBeNull();
  });

  it("counts a hand-off's conversation once, as it opens", () => {
    const handoff = (sessionId: string) =>
      ({
        page: "projects",
        projectId: "p",
        open: { kind: "conversation", agent: "codex", sessionId, runtimeId: "r1" },
      }) as const;
    // Counted once, as it opens; not again as it learns its session.
    expect(newlyOpenedConversation(null, handoff(""))).toEqual({ agent: "codex" });
    expect(newlyOpenedConversation(handoff(""), handoff("s1"))).toBeNull();
  });
});
