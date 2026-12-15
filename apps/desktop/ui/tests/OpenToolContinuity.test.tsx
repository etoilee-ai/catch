import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ApiProvider, type ChatEntry } from "../src/api";
import { LocaleProvider } from "../src/lib/LocaleProvider";
import { Transcript } from "../src/features/projects/conversation/Transcript";
import { testData } from "./fixture";
import { detailReader } from "./support/chatDetail";
import { createFakeApi } from "./support/fakeApi";

vi.mock(
  "../src/features/projects/conversation/useTranscriptVirtualizer",
  () => import("./support/virtualizer"),
);
afterEach(cleanup);

it("keeps an opened live tool, loaded output and focus when it completes, then groups it after closing", async () => {
  const api = createFakeApi(testData);
  const copy = vi.spyOn(api, "chatCopy");
  const load = vi.fn<(id: string) => Promise<string>>(async () => "full command output");
  const tool: ChatEntry = {
    id: "running-tool",
    kind: "tool",
    title: "Run tests",
    text: "output tail",
    status: "in_progress",
    detail_bytes: 100,
    unavailable_bytes: 0,
    paths: [],
    at: null,
    tool: { kind: "execute", command: "npm test" },
  };
  const user: ChatEntry = {
    ...tool,
    id: "user",
    kind: "user",
    text: "Run tests",
    status: "",
    detail_bytes: 0,
  };
  const client = new QueryClient();
  const page = (entry: ChatEntry) => (
    <LocaleProvider systemLanguage="zh">
      <ApiProvider api={api}>
        <QueryClientProvider client={client}>
          <Transcript
            entries={[user, entry]}
            agent="claude-code"
            mode="compact"
            ongoing
            loadDetail={detailReader(load)}
            files={{ agent: "claude-code", sessionId: "s1", runtimeId: "r1" }}
          />
        </QueryClientProvider>
      </ApiProvider>
    </LocaleProvider>
  );
  const view = render(page(tool));
  const details = view.container.querySelector<HTMLDetailsElement>("details.message-tool")!;
  fireEvent.click(details.querySelector("summary")!);
  await waitFor(() => expect(details.open).toBe(true));
  fireEvent.click(screen.getByRole("button", { name: "展开完整输出" }));
  expect(await screen.findByText("full command output")).toBeTruthy();
  const full = details.querySelector(".message-text > pre");
  fireEvent.click(within(details).getByText("原始调用"));
  const invocation = details.querySelector<HTMLDetailsElement>(".tool-invocation")!;
  await waitFor(() => expect(invocation.open).toBe(true));
  const raw = invocation.querySelector("pre");
  const copyButton = within(details).getByRole("button", { name: "复制（脱敏）" });
  copyButton.focus();
  view.rerender(page({ ...tool, status: "completed" }));
  expect(screen.getByText("full command output")).toBeTruthy();
  expect(view.container.querySelector("details.message-tool")).toBe(details);
  expect(details.open).toBe(true);
  expect(details.querySelector(".message-text > pre")).toBe(full);
  expect(details.querySelector(".tool-invocation")).toBe(invocation);
  expect(invocation.open).toBe(true);
  expect(invocation.querySelector("pre")).toBe(raw);
  expect(document.activeElement).toBe(copyButton);
  expect(view.container.querySelector("details.tool-run")).toBeNull();
  fireEvent.click(copyButton);
  await waitFor(() => expect(copy).toHaveBeenCalledWith("full command output"));
  expect(load).toHaveBeenCalledTimes(1);
  fireEvent.click(details.querySelector("summary")!);
  await waitFor(() => expect(view.container.querySelector("details.tool-run")).toBeTruthy());
});
