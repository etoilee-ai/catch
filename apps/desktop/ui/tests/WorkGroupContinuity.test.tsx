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

const entry = (id: string, kind: ChatEntry["kind"], fields: Partial<ChatEntry> = {}): ChatEntry => ({
  id,
  kind,
  title: "",
  text: id,
  status: "",
  detail_bytes: 0,
  unavailable_bytes: 0,
  paths: [],
  at: null,
  ...fields,
});
const user = entry("user", "user");
const progress = entry("progress", "assistant", { reply_stage: "interim" });
const tool = (id: string) =>
  entry(id, "tool", {
    title: "Run tests",
    text: "output tail",
    status: "completed",
    detail_bytes: 100,
    tool: { kind: "execute", command: "npm test" },
  });

function show(
  entries: ChatEntry[],
  read: (id: string) => Promise<string> = async (id) => `full output ${id}`,
) {
  const api = createFakeApi(testData);
  const copy = vi.spyOn(api, "chatCopy");
  const load = vi.fn<(id: string) => Promise<string>>(read);
  const client = new QueryClient();
  const page = (current: ChatEntry[], ongoing: boolean) => (
    <LocaleProvider systemLanguage="zh">
      <ApiProvider api={api}>
        <QueryClientProvider client={client}>
          <Transcript
            entries={current}
            agent="claude-code"
            mode="compact"
            ongoing={ongoing}
            loadDetail={detailReader(load)}
            files={{ agent: "claude-code", sessionId: "s1", runtimeId: "r1" }}
          />
        </QueryClientProvider>
      </ApiProvider>
    </LocaleProvider>
  );
  const view = render(page(entries, true));
  return {
    ...view,
    copy,
    load,
    update: (current: ChatEntry[], ongoing: boolean) => view.rerender(page(current, ongoing)),
  };
}

async function expand(group: HTMLDetailsElement) {
  fireEvent.click(group.querySelector("summary")!);
  await waitFor(() => expect(group.open).toBe(true));
  await waitFor(() => expect(group.querySelector("details.message-tool")).toBeTruthy());
  const details = group.querySelector<HTMLDetailsElement>("details.message-tool")!;
  fireEvent.click(details.querySelector("summary")!);
  await waitFor(() => expect(details.open).toBe(true));
  fireEvent.click(within(details).getByText("原始调用"));
  const invocation = details.querySelector<HTMLDetailsElement>("details.tool-invocation")!;
  await waitFor(() => expect(invocation.open).toBe(true));
  return { tool: details, invocation, copy: within(details).getByRole("button", { name: "复制（脱敏）" }) };
}

for (const final of [false, true]) {
  it(`preserves an expanded group's DOM, output and focus when ${final ? "the final reply" : "new progress"} folds earlier progress into it`, async () => {
    const failed = entry("failed", "tool", { status: "failed", text: "test failed" });
    const initial = [user, progress, tool("tool-1"), failed];
    const view = show(initial);
    const group = view.container.querySelector<HTMLDetailsElement>("details.tool-run")!;
    const opened = await expand(group);
    fireEvent.click(within(opened.tool).getByRole("button", { name: "展开完整输出" }));
    expect(await screen.findByText("full output tool-1")).toBeTruthy();
    const full = opened.tool.querySelector(".message-text > pre")!;
    const raw = opened.invocation.querySelector("pre")!;
    opened.copy.focus();
    const latest = entry("latest", "assistant", { reply_stage: final ? "final" : "interim" });
    view.update([...initial, latest], !final);
    expect(view.container.querySelector("details.tool-run")).toBe(group);
    expect(group.open).toBe(true);
    expect(group.querySelector("details.message-tool")).toBe(opened.tool);
    expect(opened.tool.open).toBe(true);
    expect(opened.tool.querySelector(".tool-invocation")).toBe(opened.invocation);
    expect(opened.invocation.open).toBe(true);
    expect(opened.invocation.querySelector("pre")).toBe(raw);
    expect(opened.tool.querySelector(".message-text > pre")).toBe(full);
    expect(document.activeElement).toBe(opened.copy);
    expect(within(group).getByText("progress")).toBeTruthy();
    expect(screen.getByText("full output tool-1")).toBeTruthy();
    expect(screen.getByText("latest").closest("details.tool-run")).toBeNull();
    expect(screen.getByText("test failed").closest("details")?.open).toBe(true);
    fireEvent.click(opened.copy);
    await waitFor(() => expect(view.copy).toHaveBeenCalledWith("full output tool-1"));
    expect(view.load).toHaveBeenCalledTimes(1);
  });
}

it("preserves both opened groups when progress between them folds, then merges as the reader closes them", async () => {
  const initial = [user, tool("tool-1"), progress, tool("tool-2")];
  const view = show(initial);
  const groups = [...view.container.querySelectorAll<HTMLDetailsElement>("details.tool-run")];
  const first = await expand(groups[0]!);
  const second = await expand(groups[1]!);
  for (const opened of [first, second]) {
    fireEvent.click(within(opened.tool).getByRole("button", { name: "展开完整输出" }));
  }
  await screen.findByText("full output tool-2");
  const full = second.tool.querySelector(".message-text > pre");
  const raw = second.invocation.querySelector("pre");
  second.copy.focus();
  const updated = [...initial, entry("final", "assistant", { reply_stage: "final" })];
  view.update(updated, false);
  expect([...view.container.querySelectorAll("details.tool-run")]).toEqual(groups);
  expect(groups.every((group) => group.open)).toBe(true);
  expect(document.activeElement).toBe(second.copy);
  expect(second.tool.open).toBe(true);
  expect(second.invocation.open).toBe(true);
  fireEvent.click(groups[0]!.querySelector("summary")!);
  await waitFor(() => expect(view.container.querySelectorAll("details.tool-run")).toHaveLength(1));
  expect(view.container.querySelector("details.tool-run")).toBe(groups[1]);
  expect(groups[1]!.open).toBe(true);
  expect(groups[1]!.querySelector("details.message-tool")).not.toBeNull();
  expect(second.tool.parentElement).toBe(groups[1]!.querySelector(".tool-run-entries"));
  expect(second.tool.querySelector(".message-text > pre")).toBe(full);
  expect(second.tool.querySelector(".tool-invocation")).toBe(second.invocation);
  expect(second.invocation.querySelector("pre")).toBe(raw);
  expect(second.invocation.open).toBe(true);
  expect(document.activeElement).toBe(second.copy);
  expect(view.load).toHaveBeenCalledTimes(2);
  fireEvent.click(second.copy);
  await waitFor(() => expect(view.copy).toHaveBeenLastCalledWith("full output tool-2"));
  expect(view.load).toHaveBeenCalledTimes(2);
  expect(groups[1]!.querySelector("details.message-tool")?.nextElementSibling?.textContent).toContain(
    "progress",
  );
  fireEvent.click(groups[1]!.querySelector("summary")!);
  await waitFor(() =>
    expect(view.container.querySelector<HTMLDetailsElement>("details.tool-run")?.open).toBe(false),
  );
  expect(screen.getByText("final").closest("details.tool-run")).toBeNull();
});

it("keeps loaded children as flat siblings when batch starts change and provider ids resemble header keys", async () => {
  const original = tool("batch:tool-1");
  const initial = [user, original, tool("tool-1"), entry("final", "assistant", { reply_stage: "final" })];
  const view = show(initial);
  const group = view.container.querySelector<HTMLDetailsElement>("details.tool-run")!;
  const opened = await expand(group);
  fireEvent.click(within(opened.tool).getByRole("button", { name: "展开完整输出" }));
  const full = await screen.findByText("full output batch:tool-1");
  const raw = opened.invocation.querySelector("pre")!;
  opened.copy.focus();
  const assertRetained = () => {
    expect(view.container.querySelector("details.tool-run")).toBe(group);
    expect(group.open).toBe(true);
    expect(group.querySelector(".tool-run-entries")!.children).toContain(opened.tool);
    expect(opened.tool.parentElement?.className).toBe("tool-run-entries");
    expect(opened.tool.open).toBe(true);
    expect(opened.tool.querySelector(".tool-invocation")).toBe(opened.invocation);
    expect(opened.invocation.open).toBe(true);
    expect(opened.invocation.querySelector("pre")).toBe(raw);
    expect(opened.tool.querySelector(".message-text > pre")).toBe(full);
    expect(document.activeElement).toBe(opened.copy);
    expect(view.load).toHaveBeenCalledTimes(1);
  };
  const progressBefore = entry("before", "assistant", { reply_stage: "interim" });
  const secondBatch = entry("between", "assistant", { reply_stage: "interim" });
  view.update([user, progressBefore, original, secondBatch, tool("tool-1"), initial[3]!], false);
  assertRetained();
  expect(group.querySelectorAll(".work-batch-heading")).toHaveLength(2);
  view.update(
    [user, tool("inserted"), progressBefore, original, secondBatch, tool("tool-1"), initial[3]!],
    false,
  );
  assertRetained();
  expect(group.querySelectorAll(".work-batch-heading")).toHaveLength(3);
  view.update(
    [user, progressBefore, tool("inserted"), original, secondBatch, tool("tool-1"), initial[3]!],
    false,
  );
  assertRetained();
  expect(group.querySelectorAll(".work-batch-heading")).toHaveLength(2);
  fireEvent.click(opened.copy);
  await waitFor(() => expect(view.copy).toHaveBeenCalledWith("full output batch:tool-1"));
  assertRetained();
});

it("shares a pending full read with copy while progress and a second batch arrive", async () => {
  let resolve!: (text: string) => void;
  const pending = new Promise<string>((done) => {
    resolve = done;
  });
  const initial = [user, tool("tool-1"), progress];
  const view = show(initial, async () => pending);
  const group = view.container.querySelector<HTMLDetailsElement>("details.tool-run")!;
  const opened = await expand(group);
  const raw = opened.invocation.querySelector("pre");
  fireEvent.click(within(opened.tool).getByRole("button", { name: "展开完整输出" }));
  fireEvent.click(opened.copy);
  opened.copy.focus();
  view.update(
    [
      user,
      entry("before", "assistant", { reply_stage: "interim" }),
      initial[1]!,
      progress,
      tool("tool-2"),
      entry("final", "assistant", { reply_stage: "final" }),
    ],
    false,
  );
  expect(view.container.querySelector("details.tool-run")).toBe(group);
  expect(group.querySelector("details.message-tool")).toBe(opened.tool);
  expect(opened.invocation.querySelector("pre")).toBe(raw);
  expect(opened.invocation.open).toBe(true);
  expect(document.activeElement).toBe(opened.copy);
  expect(view.load).toHaveBeenCalledTimes(1);
  resolve("  original full output\nkeep whitespace\n");
  await waitFor(() =>
    expect(view.copy).toHaveBeenLastCalledWith("  original full output\nkeep whitespace\n"),
  );
  expect(opened.tool.querySelector(".message-text > pre")?.textContent).toBe(
    "  original full output\nkeep whitespace\n",
  );
  expect(view.load).toHaveBeenCalledTimes(1);
});
