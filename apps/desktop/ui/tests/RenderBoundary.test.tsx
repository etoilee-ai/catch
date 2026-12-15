import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { ApiProvider, type ChatEntry } from "../src/api";
import { Transcript } from "../src/features/projects/conversation/Transcript";
import { LocaleProvider } from "../src/lib/LocaleProvider";
import { RenderBoundary } from "../src/shared/RenderBoundary";
import { testData } from "./fixture";
import { rail, renderApp } from "./renderApp";
import { chatDetail } from "./support/chatDetail";
import { createFakeApi } from "./support/fakeApi";
import { renderWithProviders } from "./support/renderWithProviders";

// jsdom has no viewport measurements; every entry must be present for isolation assertions.
vi.mock(
  "../src/features/projects/conversation/useTranscriptVirtualizer",
  () => import("./support/virtualizer"),
);

beforeEach(() => vi.spyOn(console, "error").mockImplementation(() => {}));
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function Broken({ broken }: { broken: boolean }) {
  if (broken) throw new Error("private content and /private/path");
  return <p>Recovered content</p>;
}

it("keeps errors private, retries explicitly and resets when the selected object changes", () => {
  const view = (broken: boolean, resetKey: string) => (
    <LocaleProvider systemLanguage="en">
      <RenderBoundary resetKey={resetKey}>
        <Broken broken={broken} />
      </RenderBoundary>
    </LocaleProvider>
  );
  const rendered = render(view(true, "first"));
  expect(screen.getByRole("alert").textContent).not.toContain("private");
  rendered.rerender(view(false, "first"));
  expect(screen.queryByText("Recovered content")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  expect(screen.getByText("Recovered content")).toBeTruthy();
  rendered.rerender(view(true, "first"));
  expect(screen.getByRole("alert")).toBeTruthy();
  rendered.rerender(view(false, "second"));
  expect(screen.getByText("Recovered content")).toBeTruthy();
});

it("keeps the app rail usable after a page render fails, and resets on navigation", async () => {
  const api = createFakeApi(testData);
  // A malformed activity payload fails during HomePage rendering, after the query succeeds.
  vi.spyOn(api, "projectActivity").mockResolvedValue([null!]);
  renderApp(testData, "zh", api, "home");
  expect(await screen.findByText("这个页面显示失败")).toBeTruthy();
  const projects = await within(rail()).findByRole("button", { name: "全部项目" });
  fireEvent.click(projects);
  expect(await screen.findByRole("heading", { name: "全部项目" })).toBeTruthy();
});

const entry = (id: string, kind: ChatEntry["kind"], text: string): ChatEntry => ({
  id,
  kind,
  text,
  title: "",
  status: "completed",
  detail_bytes: 0,
  unavailable_bytes: 0,
  paths: [],
  at: null,
});

it.each([false, true])("isolates an invalid timestamp in historical/live messages (live: %s)", (live) => {
  const api = createFakeApi(testData);
  const client = new QueryClient();
  const view = (sessionId: string, at: number) => (
    <LocaleProvider systemLanguage="zh">
      <ApiProvider api={api}>
        <QueryClientProvider client={client}>
          <Transcript
            agent="codex"
            mode="all"
            ongoing={live}
            entries={[
              entry("before", "user", "前面的消息"),
              { ...entry("broken", "assistant", "恢复后的消息"), at },
              entry("after", "assistant", "后面的消息"),
            ]}
            files={{ agent: "codex", sessionId, runtimeId: live ? "runtime" : null }}
            loadDetail={async () => chatDetail("")}
          />
        </QueryClientProvider>
      </ApiProvider>
    </LocaleProvider>
  );
  // SQLite timestamps are numbers, but values outside Date's range throw during formatting.
  const rendered = render(view("first", 1e20));
  expect(screen.getByText("这条内容显示失败")).toBeTruthy();
  expect(screen.getByText("前面的消息")).toBeTruthy();
  expect(screen.getByText("后面的消息")).toBeTruthy();
  rendered.rerender(view("second", 0));
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByText("恢复后的消息")).toBeTruthy();
});

it("isolates a failing tool inside an expanded compact group", () => {
  const badTool = entry("broken", "tool", "");
  // A malformed tool summary must not remove the healthy tools next to it.
  Object.defineProperty(badTool, "title", {
    get() {
      throw new Error("private tool input");
    },
  });
  renderWithProviders(
    <Transcript
      agent="codex"
      mode="compact"
      ongoing={false}
      entries={[entry("prompt", "user", "检查结果"), badTool, entry("healthy", "tool", "正常的工具结果")]}
      files={{ agent: "codex", sessionId: "first", runtimeId: null }}
      loadDetail={async () => chatDetail("")}
    />,
    { api: createFakeApi(testData) },
  );
  const group = screen.getByText(/2 次工具调用/).closest("details")!;
  group.open = true;
  fireEvent(group, new Event("toggle"));
  expect(screen.getByText("这条内容显示失败")).toBeTruthy();
  expect(screen.getAllByText("正常的工具结果").length).toBeGreaterThan(0);
  expect(screen.getByText("检查结果")).toBeTruthy();
});
