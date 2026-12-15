import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ApiProvider, type ChatEntry } from "../src/api";
import { LocaleProvider } from "../src/lib/LocaleProvider";
import { Transcript } from "../src/features/projects/conversation/Transcript";
import { testData } from "./fixture";
import { detailReader } from "./support/chatDetail";
import { createFakeApi } from "./support/fakeApi";

vi.mock("../src/features/projects/conversation/useTranscriptVirtualizer", () => ({
  useTranscriptVirtualizer: (_scroll: unknown, entries: { id: string }[]) => ({
    rows: entries.map((entry, index) => ({ key: entry.id, index, start: 0 })),
    entries,
    total: 100,
    showJump: false,
    measure: () => {},
    scrollToEnd: () => {},
    pauseFollowing: () => {},
    cancelNavigation: () => {},
  }),
}));
afterEach(cleanup);
const bytes = (text: string) => new TextEncoder().encode(text).byteLength;
const footer = '\n\n{"exit_code":7,"signal":null}';

function harness(stdout: string, raw = stdout + footer) {
  const api = createFakeApi(testData);
  const copy = vi.spyOn(api, "chatCopy");
  const load = vi.fn<(id: string, expectedRevision?: string) => Promise<string>>(async () => raw);
  const entry: ChatEntry = {
    id: "terminal",
    kind: "tool",
    title: "Run",
    text: "tail",
    status: "failed",
    detail_bytes: bytes(raw),
    detail_revision: "1",
    detail_format: "text",
    terminal: { output_utf16: stdout.length, exit_code: 7 },
    unavailable_bytes: 0,
    paths: [],
    at: null,
  };
  const client = new QueryClient();
  const page = (selected = entry, sessionId = "session") => (
    <LocaleProvider systemLanguage="zh">
      <ApiProvider api={api}>
        <QueryClientProvider client={client}>
          <Transcript
            entries={[selected]}
            agent="codex"
            mode="all"
            ongoing={true}
            loadDetail={detailReader(load, selected)}
            files={{ agent: "codex", sessionId, runtimeId: "runtime" }}
          />
        </QueryClientProvider>
      </ApiProvider>
    </LocaleProvider>
  );
  const view = render(page());
  const diagnostics = () => view.container.querySelector<HTMLDetailsElement>(".tool-diagnostics")!;
  const full = () => view.container.querySelector(".message-text > pre")!;
  return { ...view, entry, page, copy, load, diagnostics, full };
}

it("mounts a 60 MiB raw diagnostic body only while opened and shares its exact cached payload", async () => {
  const stdout = "L".repeat(60 * 1024 * 1024) + "🌿\r\n";
  const raw = stdout + footer;
  const { diagnostics, full, load, copy } = harness(stdout, raw);
  fireEvent.click(screen.getByRole("button", { name: "展开完整输出" }));
  await waitFor(() => expect(full().textContent?.length).toBe(stdout.length));
  const output = full();
  const normalCopy = screen.getByRole("button", { name: "复制（脱敏）" });
  normalCopy.focus();
  expect(diagnostics().open).toBe(false);
  expect(
    diagnostics().querySelector("pre") === null,
    "collapsed diagnostics must not materialize a second complete output",
  ).toBe(true);
  fireEvent.click(diagnostics().querySelector("summary")!);
  await waitFor(() => expect(diagnostics().querySelector("pre")).not.toBeNull());
  const pre = diagnostics().querySelector("pre")!;
  expect(diagnostics().open).toBe(true);
  expect(bytes(pre.textContent!)).toBe(62914597);
  const renderedEqualsRaw = pre.textContent === raw;
  expect(renderedEqualsRaw).toBe(true);
  expect(document.activeElement).toBe(normalCopy);
  fireEvent.click(screen.getByRole("button", { name: "复制原始诊断（脱敏）" }));
  await waitFor(() => expect(copy).toHaveBeenCalledTimes(1));
  const copiedEqualsRaw = copy.mock.lastCall![0] === raw;
  expect(copiedEqualsRaw).toBe(true);
  fireEvent.click(diagnostics().querySelector("summary")!);
  await waitFor(() => expect(diagnostics().querySelector("pre")).toBeNull());
  expect(diagnostics().open).toBe(false);
  expect(full()).toBe(output);
  expect(full().textContent === stdout).toBe(true);
  expect(document.activeElement).toBe(normalCopy);
  expect(load).toHaveBeenCalledTimes(1);
  expect(load).toHaveBeenLastCalledWith("terminal", "1");
  console.warn(
    JSON.stringify({
      proof: "60MiB-diagnostics-disclosure",
      stdout_utf16: stdout.length,
      raw_utf16: raw.length,
      raw_utf8: bytes(raw),
      rendered_equals_raw: renderedEqualsRaw,
      copied_equals_raw: copiedEqualsRaw,
      collapsed_raw_nodes: 0,
      open_raw_nodes: 1,
      closed_raw_nodes: 0,
      detail_reads: load.mock.calls.length,
      focus_preserved: document.activeElement === normalCopy,
    }),
  );
});

it("does not mount late full detail after diagnostics closes and reopens from the same pending read", async () => {
  const stdout = "A🌿\r\nB\n";
  const raw = stdout + footer;
  const { diagnostics, load, full } = harness(stdout, raw);
  let resolve!: (text: string) => void;
  load.mockImplementation(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  fireEvent.click(diagnostics().querySelector("summary")!);
  await waitFor(() => expect(load).toHaveBeenCalledTimes(1));
  expect(diagnostics().querySelector("pre")).toBeNull();
  fireEvent.click(diagnostics().querySelector("summary")!);
  await waitFor(() => expect(diagnostics().open).toBe(false));
  resolve(raw);
  await waitFor(() => expect(full().textContent).toBe(stdout));
  expect(diagnostics().querySelector("pre")).toBeNull();
  fireEvent.click(diagnostics().querySelector("summary")!);
  await waitFor(() => expect(diagnostics().querySelector("pre")?.textContent).toBe(raw));
  expect(load).toHaveBeenCalledTimes(1);
  fireEvent.click(diagnostics().querySelector("summary")!);
  await waitFor(() => expect(diagnostics().querySelector("pre")).toBeNull());
});

it("keeps loaded absent facts authoritative until a new read", async () => {
  const stdout = "A🌿\r\nB\n";
  const raw = stdout + footer;
  const { entry, page, rerender, full, diagnostics, load, copy } = harness(stdout, raw);
  const before: ChatEntry = { ...entry, terminal: undefined, text: raw };
  rerender(page(before));
  fireEvent.click(screen.getByRole("button", { name: "展开完整输出" }));
  await waitFor(() => expect(full().textContent).toBe(raw));
  const output = full();
  const button = screen.getByRole("button", { name: "复制（脱敏）" });
  button.focus();
  const after = { ...entry, detail_revision: "2", text: stdout };
  rerender(page(after));
  expect(full().textContent).toBe(raw);
  expect(diagnostics()).toBeNull();
  expect(screen.queryByText("退出码 7", { exact: true })).toBeNull();
  expect(full()).toBe(output);
  expect(document.activeElement).toBe(button);
  expect(load).toHaveBeenCalledTimes(1);
  fireEvent.click(button);
  await waitFor(() => expect(copy).toHaveBeenLastCalledWith(stdout));
  expect(full().textContent).toBe(stdout);
  expect(screen.getByText("退出码 7", { exact: true })).toBeTruthy();
  expect(diagnostics().querySelector("pre")).toBeNull();
  expect(document.activeElement).toBe(button);
  expect(load).toHaveBeenCalledTimes(2);
  expect(load).toHaveBeenLastCalledWith(entry.id, "2");
});

it("keeps the loaded outcome while newer terminal facts wait for their own body", async () => {
  const { entry, page, rerender, full, diagnostics, load } = harness("A");
  fireEvent.click(screen.getByRole("button", { name: "展开完整输出" }));
  await waitFor(() => expect(full().textContent).toBe("A"));
  rerender(
    page({ ...entry, detail_revision: "2", terminal: { output_utf16: 1, exit_code: 9, signal: "TERM" } }),
  );
  expect(full().textContent).toBe("A");
  expect(screen.getByText("退出码 7", { exact: true })).toBeTruthy();
  expect(screen.queryByText(/退出码 9/)).toBeNull();
  fireEvent.click(diagnostics().querySelector("summary")!);
  await waitFor(() => expect(diagnostics().querySelector("pre")?.textContent).toBe("A" + footer));
  expect(load).toHaveBeenCalledTimes(1);
});

it("treats a zero UTF16 output boundary as known empty output", async () => {
  const { full, diagnostics, copy, load } = harness("");
  fireEvent.click(screen.getByRole("button", { name: "展开完整输出" }));
  await waitFor(() => expect(full()).toBeNull());
  fireEvent.click(screen.getByRole("button", { name: "复制（脱敏）" }));
  await waitFor(() => expect(copy).toHaveBeenLastCalledWith(""));
  fireEvent.click(diagnostics().querySelector("summary")!);
  await waitFor(() => expect(diagnostics().querySelector("pre")?.textContent).toBe(footer));
  expect(load).toHaveBeenCalledTimes(1);
});

it("keeps loaded raw available when newer metadata has no terminal or retained bytes", async () => {
  const { entry, page, rerender, full, diagnostics, copy } = harness("A");
  fireEvent.click(screen.getByRole("button", { name: "展开完整输出" }));
  await waitFor(() => expect(full().textContent).toBe("A"));
  fireEvent.click(diagnostics().querySelector("summary")!);
  await waitFor(() => expect(diagnostics().querySelector("pre")?.textContent).toBe("A" + footer));
  const normal = screen.getByRole("button", { name: "复制（脱敏）" });
  const raw = screen.getByRole("button", { name: "复制原始诊断（脱敏）" });
  raw.focus();
  let finishWrite!: () => void;
  const writing = new Promise<void>((resolve) => {
    finishWrite = resolve;
  });
  copy.mockImplementationOnce(() => writing);
  rerender(page({ ...entry, detail_revision: "2", terminal: undefined, detail_bytes: 0, text: "" }));
  expect(diagnostics()).not.toBeNull();
  expect(diagnostics().querySelector("pre")?.textContent).toBe("A" + footer);
  expect(screen.getByText("退出码 7", { exact: true })).toBeTruthy();
  fireEvent.click(raw);
  await waitFor(() => expect(copy).toHaveBeenLastCalledWith(""));
  await waitFor(() => expect(full()).toBeNull());
  expect(diagnostics()).toBeNull();
  expect(normal.hasAttribute("disabled")).toBe(false);
  expect(document.activeElement).toBe(normal);
  expect(screen.queryByText("已复制", { exact: true })).toBeNull();
  finishWrite();
  await writing;
  await screen.findByText("已复制", { exact: true });
  expect(document.activeElement).toBe(normal);
});

it("reappears collapsed after an open raw viewer retires with a different interpretation", async () => {
  const { entry, page, rerender, full, diagnostics, load, copy } = harness("A");
  fireEvent.click(screen.getByRole("button", { name: "展开完整输出" }));
  await waitFor(() => expect(full().textContent).toBe("A"));
  fireEvent.click(diagnostics().querySelector("summary")!);
  await waitFor(() => expect(diagnostics().querySelector("pre")?.textContent).toBe("A" + footer));
  rerender(page({ ...entry, detail_revision: "2", terminal: undefined, detail_bytes: 0, text: "" }));
  fireEvent.click(screen.getByRole("button", { name: "复制（脱敏）" }));
  await waitFor(() => expect(copy).toHaveBeenLastCalledWith(""));
  await waitFor(() => expect(diagnostics()).toBeNull());
  const rawC = 'C\n\n{"exit_code":9,"signal":null}';
  load.mockResolvedValueOnce(rawC);
  rerender(
    page({
      ...entry,
      detail_revision: "3",
      text: "C",
      detail_bytes: bytes(rawC),
      terminal: { output_utf16: 1, exit_code: 9 },
    }),
  );
  fireEvent.click(screen.getByRole("button", { name: "读取最新输出" }));
  await waitFor(() => expect(full().textContent).toBe("C"));
  expect(diagnostics().open).toBe(false);
  expect(diagnostics().querySelector("pre")).toBeNull();
});

it.each([false, true])(
  "does not reclaim focus after the user leaves raw diagnostics (retired=%s)",
  async (retired) => {
    const view = harness("A");
    fireEvent.click(screen.getByRole("button", { name: "展开完整输出" }));
    await waitFor(() => expect(view.full().textContent).toBe("A"));
    fireEvent.click(view.diagnostics().querySelector("summary")!);
    await waitFor(() => expect(view.diagnostics().querySelector("pre")).not.toBeNull());
    const raw = screen.getByRole("button", { name: "复制原始诊断（脱敏）" });
    raw.focus();
    let finishRead!: (value: string) => void;
    const reading = new Promise<string>((resolve) => {
      finishRead = resolve;
    });
    let finishWrite!: () => void;
    const writing = new Promise<void>((resolve) => {
      finishWrite = resolve;
    });
    view.load.mockImplementationOnce(() => reading);
    view.copy.mockImplementationOnce(() => writing);
    view.rerender(
      view.page({
        ...view.entry,
        detail_revision: "2",
        terminal: undefined,
        detail_bytes: 7,
        text: "plain B",
      }),
    );
    fireEvent.click(raw);
    await waitFor(() => expect(view.load).toHaveBeenCalledTimes(2));
    const outside = document.createElement("button");
    document.body.append(outside);
    outside.focus();
    if (retired) view.unmount();
    try {
      finishRead("plain B");
      await reading;
      await waitFor(() =>
        expect(retired ? outside.isConnected : view.full().textContent).toBe(retired ? true : "plain B"),
      );
      expect(document.activeElement).toBe(outside);
      finishWrite();
      await writing;
      await waitFor(() => expect(document.activeElement).toBe(outside));
    } finally {
      if (!retired) view.unmount();
      outside.remove();
    }
  },
);
