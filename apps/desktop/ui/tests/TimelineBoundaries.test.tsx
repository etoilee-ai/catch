import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";

import { Spans } from "../src/features/projects/board/ProjectTimeline";
import { ProjectTree } from "../src/features/projects/board/ProjectTree";
import type { Conversation } from "../src/features/projects/board/tree";
import { testData } from "./fixture";
import { createFakeApi } from "./support/fakeApi";
import { renderWithProviders } from "./support/renderWithProviders";

afterEach(cleanup);
const window = { start: 1000, end: 2000, ticks: [], bands: [] };
const conversation: Conversation = {
  session: { ...testData.sessions[0]!, updated_at: 2000 },
  spans: [{ start: 2000, end: 2000 }],
  artifacts: [],
  hits: 0,
};

it("offers Later instead of drawing activity at the exclusive end of the day", () => {
  const { container } = renderWithProviders(
    <Spans
      timeZone="UTC"
      title={conversation.session.first_prompt}
      conversation={conversation}
      window={window}
      agent="Claude Code"
      located={null}
      onLocate={() => {}}
    />,
    { api: createFakeApi(testData) },
  );
  expect(container.querySelector(".timeline-capsule")).toBeNull();
  expect(screen.getByRole("button", { name: /定位到.*会话/ }).textContent).toBe("更晚 →");
});

it("draws point activity at the inclusive start of the day", () => {
  const { container } = renderWithProviders(
    <Spans
      timeZone="UTC"
      title={conversation.session.first_prompt}
      conversation={{ ...conversation, spans: [{ start: 1000, end: 1000 }] }}
      window={window}
      agent="Claude Code"
      located={null}
      onLocate={() => {}}
    />,
    { api: createFakeApi(testData) },
  );
  expect(container.querySelector(".timeline-capsule")).not.toBeNull();
});

it("leaves an artifact written at the closing midnight for the next day", () => {
  const artifact = { ...testData.artifacts![0]!, written_at: window.end };
  const { container } = renderWithProviders(
    <ProjectTree
      rows={[{ kind: "artifact", key: "artifact", artifact, conversation, color: null, end: true }]}
      window={window}
      now={3000}
      selection={null}
      navigation={{ locate: () => {} }}
      emptyQuery={null}
      projectLabel={() => ""}
      onToggleProject={() => {}}
      onToggleArtifacts={() => {}}
      onOpenConversation={() => {}}
      onOpenArtifact={() => {}}
      footer={null}
    />,
    { api: createFakeApi(testData) },
  );
  expect(container.querySelector(".timeline-dot")).toBeNull();
});

it("names both the conversation and direction in a screen reader's button list", () => {
  renderWithProviders(
    <>
      {[
        { at: 0, title: "旧会话" },
        { at: 3000, title: "新会话" },
      ].map(({ at, title }) => (
        <Spans
          timeZone="UTC"
          key={at}
          title={title}
          conversation={{
            ...conversation,
            session: { ...conversation.session, updated_at: at, source_title: title },
            spans: [],
          }}
          window={window}
          agent="Claude Code"
          located={null}
          onLocate={() => {}}
        />
      ))}
    </>,
    { api: createFakeApi(testData) },
  );
  expect(screen.getByRole("button", { name: /← 更早.*旧会话/ })).toBeTruthy();
  expect(screen.getByRole("button", { name: /更晚 →.*新会话/ })).toBeTruthy();
});

it("distinguishes equally titled conversations by their recorded activity context", () => {
  const today = new Date(2026, 11, 9).getTime();
  const historyWindow = { ...window, start: today, end: today + 86_400_000 };
  renderWithProviders(
    <>
      {[new Date(2026, 10, 17, 16, 20), new Date(2026, 10, 18, 16, 20)].map((date) => (
        <Spans
          timeZone="UTC"
          key={date.getTime()}
          title="Continue"
          conversation={{
            ...conversation,
            session: { ...conversation.session, updated_at: date.getTime() },
            spans: [],
          }}
          window={historyWindow}
          agent="Claude Code"
          located={null}
          onLocate={() => {}}
        />
      ))}
    </>,
    { api: createFakeApi(testData) },
  );
  const names = screen
    .getAllByRole("button", { name: /Continue/ })
    .map((button) => button.getAttribute("aria-label"));
  expect(new Set(names).size).toBe(2);
  expect(names.every((name) => name?.includes("Claude Code") && name.includes("2026"))).toBe(true);
});

it("labels edge context as activity within the displayed range, not complete session times", () => {
  const { container } = renderWithProviders(
    <Spans
      timeZone="UTC"
      title="Crossing midnight"
      conversation={{ ...conversation, spans: [{ start: 1200, end: 2300 }] }}
      window={window}
      agent="Claude Code"
      located={null}
      onLocate={() => {}}
    />,
    { api: createFakeApi(testData) },
  );
  expect(container.querySelector(".timeline-capsule")?.getAttribute("title")).toContain("本范围内");
  expect(container.querySelector(".timeline-span-label")?.textContent).toContain("本范围内");
});

it.each([1800, 1900])("preserves the located activity after a later sync (span end %s)", (end) => {
  const { container } = renderWithProviders(
    <Spans
      timeZone="UTC"
      title="Located conversation"
      conversation={{
        ...conversation,
        session: { ...conversation.session, updated_at: 3000 },
        spans: [{ start: 1500, end }],
      }}
      window={window}
      agent="Claude Code"
      located={1800}
      onLocate={() => {}}
    />,
    { api: createFakeApi(testData) },
  );
  expect(container.querySelector(".timeline-capsule[data-located]")).not.toBeNull();
});

it.each(["ArrowUp", "ArrowDown"])("walks from the jump button's conversation with %s", (key) => {
  renderWithProviders(
    <ProjectTree
      rows={["First", "Middle", "Last"].map((title) => ({
        kind: "conversation",
        key: title,
        conversation: {
          ...conversation,
          session: { ...conversation.session, source_title: title },
          spans: [],
        },
      }))}
      window={window}
      now={3000}
      selection={null}
      navigation={{ locate: () => {} }}
      emptyQuery={null}
      projectLabel={() => ""}
      onToggleProject={() => {}}
      onToggleArtifacts={() => {}}
      onOpenConversation={() => {}}
      onOpenArtifact={() => {}}
      footer={null}
    />,
    { api: createFakeApi(testData) },
  );
  screen.getAllByRole("button").forEach((button) => Object.assign(button, { scrollIntoView: () => {} }));
  const jump = screen.getByRole("button", { name: /定位到.*Middle/ });
  jump.focus();
  fireEvent.keyDown(jump, { key });
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: key === "ArrowUp" ? /^First/ : /^Last/ }),
  );
});
