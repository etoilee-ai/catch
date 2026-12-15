import { chatDetail } from "./support/chatDetail";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { createRef } from "react";

import { ApiProvider, type Api, type ChatEntry, type ChatFilePreview } from "../src/api";
import { createFakeApi } from "./support/fakeApi";
import { ConversationPane } from "../src/features/projects/conversation/ConversationPane";
import { Transcript } from "../src/features/projects/conversation/Transcript";
import { FileReferencePreview } from "../src/features/projects/conversation/FileReferencePreview";
import { LocaleProvider } from "../src/lib/LocaleProvider";
import { testData } from "./fixture";

vi.mock("../src/features/projects/conversation/useTranscriptVirtualizer", () => ({
  useTranscriptVirtualizer: (_scroll: unknown, entries: { id: string }[]) => ({
    rows: entries.map((entry, index) => ({ key: entry.id, index, start: 0 })),
    entries,
    total: 100,
    showJump: false,
    measure: () => {},
    cancelNavigation: () => {},
    pauseFollowing: () => {},
    scrollToEnd: () => {},
  }),
}));

vi.mock("../src/shared/PierreFile", () => import("./support/plainFile"));

afterEach(cleanup);

const originalShow = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, "showModal");
const originalClose = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, "close");
const originalScroll = Object.getOwnPropertyDescriptor(Element.prototype, "scrollIntoView");
beforeAll(() => {
  Object.defineProperty(HTMLDialogElement.prototype, "showModal", {
    configurable: true,
    value: function (this: HTMLDialogElement) {
      this.open = true;
    },
  });
  Object.defineProperty(HTMLDialogElement.prototype, "close", {
    configurable: true,
    value: function (this: HTMLDialogElement) {
      this.open = false;
      this.dispatchEvent(new Event("close"));
    },
  });
  Object.defineProperty(Element.prototype, "scrollIntoView", {
    configurable: true,
    value: vi.fn<HTMLElement["scrollIntoView"]>(),
  });
});
afterAll(() => {
  for (const [prototype, property, original] of [
    [HTMLDialogElement.prototype, "showModal", originalShow],
    [HTMLDialogElement.prototype, "close", originalClose],
    [Element.prototype, "scrollIntoView", originalScroll],
  ] as const) {
    if (original) Object.defineProperty(prototype, property, original);
    else Reflect.deleteProperty(prototype, property);
  }
});

const target = "features/RequestCard.tsx:69";
const messageText = `位置：\`${target}\`，或查看[实现](file:///w/features/RequestCard.tsx#L69)。`;
const entry: ChatEntry = {
  id: "answer",
  kind: "assistant",
  reply_stage: "final",
  title: "",
  text: messageText,
  status: "completed",
  detail_bytes: 0,
  unavailable_bytes: 0,
  paths: [],
  at: null,
};
const preview: ChatFilePreview = {
  path: `/w/${"directory/".repeat(36)}features/RequestCard.tsx`,
  text: `${"// preceding line\n".repeat(68)}const current = 2;\n`,
  first_line: 1,
  last_line: 70,
  truncated: false,
  requested: { path: "features/RequestCard.tsx", line: 69, column: null },
  location: "visible",
};

function page(api: Api, session = "references", client = new QueryClient()) {
  return (
    <LocaleProvider systemLanguage="zh">
      <ApiProvider api={api}>
        <QueryClientProvider client={client}>
          <ConversationPane
            key={session}
            agent="codex"
            sessionId={session}
            span=""
            artifacts={[]}
            onPreview={() => {}}
            onConnected={() => {}}
            onFocusRuntimeChange={() => {}}
            onSessionKnown={() => {}}
            onClose={() => {}}
          />
        </QueryClientProvider>
      </ApiProvider>
    </LocaleProvider>
  );
}

function historyApi() {
  const api = createFakeApi(testData);
  vi.spyOn(api, "chatHistory").mockImplementation(async (_agent, session) => ({
    agent: "codex",
    session_id: session,
    cwd: "/w",
    source_available: true,
    entries: [entry],
    notice: null,
  }));
  return api;
}

it("previews an authored file reference and copies the complete original message", async () => {
  const api = historyApi();
  const read = vi.spyOn(api, "chatReferencePreview").mockResolvedValue(preview);
  const copy = vi.spyOn(api, "chatCopy");
  render(page(api));
  const reference = await screen.findByRole("button", { name: `预览文件：${target}` });
  expect(reference.textContent).toBe(target);
  fireEvent.click(reference);
  expect(await screen.findByRole("dialog", { name: "当前文件" })).toBeTruthy();
  expect(read).toHaveBeenCalledWith(
    {
      agent: "codex",
      session_id: "references",
      runtime_id: null,
      branch_id: null,
      cwd: "/w",
    },
    "answer",
    target,
    "inline_code",
  );
  await waitFor(() => expect(document.querySelector("mark")?.textContent).toBe("const current = 2;"));
  fireEvent.click(screen.getByRole("button", { name: "复制完整路径" }));
  await waitFor(() => expect(copy).toHaveBeenCalledWith(preview.path));
  fireEvent.click(screen.getByRole("button", { name: "关闭文件预览" }));
  expect(document.activeElement).toBe(reference);
  const article = screen.getByRole("article");
  fireEvent.click(within(article).getByRole("button", { name: "复制（脱敏）" }));
  expect(copy).toHaveBeenCalledWith(messageText);
});

it("shows the core reason, retries explicitly and retains original local-link targets", async () => {
  const api = historyApi();
  const read = vi
    .spyOn(api, "chatReferencePreview")
    .mockRejectedValueOnce({ kind: "chat_reference", reason: { code: "ambiguous" } })
    .mockResolvedValue(preview);
  render(page(api));
  fireEvent.click(
    await screen.findByRole("button", { name: "预览文件：file:///w/features/RequestCard.tsx#L69" }),
  );
  expect((await screen.findByRole("alert")).textContent).toContain("多个文件符合这个引用");
  expect(read).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole("button", { name: "重试" }));
  await waitFor(() => expect(document.querySelector("mark")?.textContent).toBe("const current = 2;"));
  expect(read.mock.calls.map((call) => call.slice(1))).toEqual([
    ["answer", "file:///w/features/RequestCard.tsx#L69", "link"],
    ["answer", "file:///w/features/RequestCard.tsx#L69", "link"],
  ]);
});

it.each([
  ["outside_preview", "引用位置超出了本次预览范围。"],
  ["outside_file", "当前文件没有引用的行号。"],
  ["outside_line", "当前行没有引用的列号。"],
] as const)("keeps a %s limit explicit without highlighting a guessed location", async (location, note) => {
  const api = historyApi();
  vi.spyOn(api, "chatReferencePreview").mockResolvedValue({ ...preview, location });
  render(page(api));
  fireEvent.click(await screen.findByRole("button", { name: `预览文件：${target}` }));
  expect(await screen.findByText(note)).toBeTruthy();
  expect(document.querySelector("mark")).toBeNull();
  expect(document.querySelector("pre")?.textContent).toBe(preview.text);
});

it("retires a pending read on close and reads again for a new activation", async () => {
  const api = historyApi();
  const waiting: ((value: ChatFilePreview) => void)[] = [];
  const read = vi
    .spyOn(api, "chatReferencePreview")
    .mockImplementation(() => new Promise((resolve) => waiting.push(resolve)));
  render(page(api));
  const reference = await screen.findByRole("button", { name: `预览文件：${target}` });
  fireEvent.click(reference);
  await waitFor(() => expect(read).toHaveBeenCalledTimes(1));
  expect(screen.getByLabelText("正在读取文件")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "关闭文件预览" }));
  fireEvent.click(reference);
  await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
  await act(async () => waiting[0]!({ ...preview, text: "obsolete output" }));
  expect(screen.queryByText("obsolete output")).toBeNull();
  await act(async () => waiting[1]!(preview));
  await waitFor(() => expect(document.querySelector("mark")?.textContent).toBe("const current = 2;"));
});

it("retires an old conversation's pending read on a scope change", async () => {
  const api = historyApi();
  let resolve: (value: ChatFilePreview) => void = () => {};
  vi.spyOn(api, "chatReferencePreview").mockImplementation(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  const client = new QueryClient();
  const { rerender } = render(page(api, "references", client));
  fireEvent.click(await screen.findByRole("button", { name: `预览文件：${target}` }));
  await screen.findByRole("dialog", { name: "当前文件" });
  rerender(page(api, "other", client));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await act(async () => resolve({ ...preview, text: "old conversation output" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.queryByText("old conversation output")).toBeNull();
});

it("uses the connected runtime identity and keeps very many short lines in bounded DOM", async () => {
  const api = createFakeApi({
    ...testData,
    runtimes: [
      {
        runtime_id: "live-reference",
        session_id: "references",
        agent: "codex",
        cwd: "/live",
        phase: "ready",
        streaming_entry_id: null,
        turn: 1,
        can_steer: false,
        entries: [entry],
        requests: [],
        error: null,
        auth_required: false,
        stop_reason: "EndTurn",
      },
    ],
  });
  const body = "\n".repeat(500_000);
  const read = vi
    .spyOn(api, "chatReferencePreview")
    .mockResolvedValue({ ...preview, text: body, last_line: 500_001 });
  render(page(api));
  fireEvent.click(await screen.findByRole("button", { name: `预览文件：${target}` }));
  await waitFor(() => expect(document.querySelector("pre")?.textContent).toBe(body));
  expect(document.querySelector("pre")?.childNodes.length).toBeLessThan(6);
  expect(read.mock.calls[0]?.[0]).toEqual({
    agent: "codex",
    session_id: "references",
    runtime_id: "live-reference",
    branch_id: null,
    cwd: "/live",
  });
});

it("closes a pending inspector when its cwd changes without remounting the transcript", async () => {
  const api = historyApi();
  let resolve: (value: ChatFilePreview) => void = () => {};
  const read = vi.spyOn(api, "chatReferencePreview").mockImplementation(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  const client = new QueryClient();
  const frame = (cwd: string) => (
    <LocaleProvider systemLanguage="zh">
      <ApiProvider api={api}>
        <QueryClientProvider client={client}>
          <Transcript
            agent="codex"
            mode="all"
            ongoing={false}
            entries={[entry]}
            loadDetail={async () => chatDetail("")}
            files={{ agent: "codex", sessionId: "references", runtimeId: null }}
            referenceScope={{
              agent: "codex",
              session_id: "references",
              runtime_id: null,
              branch_id: null,
              cwd,
            }}
          />
        </QueryClientProvider>
      </ApiProvider>
    </LocaleProvider>
  );
  const { rerender } = render(frame("/old"));
  fireEvent.click(screen.getByRole("button", { name: `预览文件：${target}` }));
  await waitFor(() => expect(read).toHaveBeenCalledTimes(1));
  rerender(frame("/new"));
  expect(screen.queryByRole("dialog")).toBeNull();
  await act(async () => resolve(preview));
  expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: `预览文件：${target}` }));
  await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
  expect(read.mock.calls[1]?.[0].cwd).toBe("/new");
});

it("uses the branch reader's directory and branch identity", async () => {
  const history = {
    agent: "codex",
    session_id: "references",
    cwd: "/parent",
    source_available: true,
    entries: [entry],
    notice: null,
    branches: [{ id: "worker", label: "worker", record_prefix: "worker/" }],
  };
  const api = createFakeApi({
    ...testData,
    histories: [history],
    branchHistories: [
      {
        ...history,
        branchId: "worker",
        cwd: "/worker",
        branches: [],
      },
    ],
  });
  const read = vi.spyOn(api, "chatReferencePreview").mockResolvedValue(preview);
  render(page(api));
  fireEvent.click(await screen.findByText("子会话 · 1", { exact: true }));
  fireEvent.click(await screen.findByRole("button", { name: "子会话 worker" }));
  fireEvent.click(await screen.findByRole("button", { name: `预览文件：${target}` }));
  await waitFor(() => expect(read).toHaveBeenCalled());
  expect(read.mock.calls[0]?.[0]).toEqual({
    agent: "codex",
    session_id: "references",
    runtime_id: null,
    branch_id: "worker",
    cwd: "/worker",
  });
});

function renderFile(text: string, line: number, column: number | null) {
  const api = historyApi();
  vi.spyOn(api, "chatReferencePreview").mockResolvedValue({
    ...preview,
    text,
    last_line: line,
    requested: { path: "unicode.ts", line, column },
    location: "visible",
  });
  render(
    <LocaleProvider systemLanguage="zh">
      <ApiProvider api={api}>
        <QueryClientProvider client={new QueryClient()}>
          <FileReferencePreview
            fallback={createRef()}
            onClose={() => {}}
            selection={{
              activation: "unicode",
              entryId: "unicode",
              scope: {
                agent: "codex",
                session_id: "references",
                runtime_id: null,
                branch_id: null,
                cwd: "/w",
              },
              reference: {
                target: `unicode.ts:${line}${column === null ? "" : `:${column}`}`,
                kind: "inline_code",
              },
              trigger: document.createElement("button"),
            }}
          />
        </QueryClientProvider>
      </ApiProvider>
    </LocaleProvider>,
  );
}

it.each([3, 5, 8, 10, 11])(
  "keeps emoji/ZWJ/combining text in one node at UTF16 column %s",
  async (column) => {
    const line = "汉👩‍💻e\u0301🙂";
    renderFile(`${line}\r\n`, 1, column);
    await screen.findByText(`第 1 行，第 ${column} 列`);
    const mark = document.querySelector("mark")!;
    expect(mark.childNodes).toHaveLength(1);
    expect(mark.firstChild?.textContent).toBe(line);
    expect(document.querySelector("pre")?.textContent).toBe(`${line}\r\n`);
  },
);

it.each([
  ["", 1],
  ["x\r\n", 2],
] as const)("marks an actual empty line without adding file text: %j", async (text, line) => {
  renderFile(text, line, null);
  await screen.findByText(`第 ${line} 行`);
  expect(document.querySelector("mark")?.dataset.referenceLine).toBe(String(line));
  expect(document.querySelector("mark")?.textContent).toBe("");
  expect(document.querySelector("pre")?.textContent).toBe(text);
});

it("copies the exact native prompt while only its authored Markdown destination gets an action", async () => {
  const command = String.raw`sh -c 'printf "A\nB\n" >&2; exit 7'`;
  const text = `Read src/view.tsx. Run \`${command}\`. Then reply only \`[view](src/view.tsx:3)\`.`;
  const api = createFakeApi({
    ...testData,
    histories: [
      {
        agent: "codex",
        session_id: "references",
        cwd: "/w",
        source_available: true,
        notice: null,
        entries: [
          { ...entry, id: "native-prompt", kind: "user", text },
          { ...entry, text: "[view](src/view.tsx:3)" },
        ],
      },
    ],
  });
  const read = vi.spyOn(api, "chatReferencePreview").mockResolvedValue({
    ...preview,
    path: "/w/src/view.tsx",
    text: "first\nsecond\ncurrent baseline\n",
    last_line: 4,
    requested: { path: "src/view.tsx", line: 3, column: null },
  });
  const copy = vi.spyOn(api, "chatCopy");
  render(page(api));
  const reference = await screen.findByRole("button", { name: "预览文件：src/view.tsx:3" });
  expect(screen.getAllByRole("button", { name: /^预览文件：/u })).toEqual([reference]);
  const prompt = screen.getByText(command).closest("article")!;
  fireEvent.click(within(prompt).getByRole("button", { name: "复制（脱敏）" }));
  await waitFor(() => expect(copy).toHaveBeenCalledWith(text));
  fireEvent.click(reference);
  await waitFor(() =>
    expect(read).toHaveBeenCalledWith(
      {
        agent: "codex",
        session_id: "references",
        runtime_id: null,
        branch_id: null,
        cwd: "/w",
      },
      entry.id,
      "src/view.tsx:3",
      "link",
    ),
  );
  await waitFor(() => expect(document.querySelector("mark")?.textContent).toBe("current baseline"));
});

it("shows a raster preview, handles decode failure and retries without losing the dialog", async () => {
  const api = historyApi();
  const read = vi.spyOn(api, "chatReferencePreview").mockResolvedValue({
    ...preview,
    text: "",
    requested: { path: "/tmp/scratchpad/view.png", line: null, column: null },
    image_data_url: "data:image/png;base64,AAAA",
  });
  render(page(api));
  const reference = await screen.findByRole("button", { name: `预览文件：${target}` });
  fireEvent.click(reference);
  const image = await screen.findByRole("img", { name: "当前截图" });
  expect(image.getAttribute("src")).toBe("data:image/png;base64,AAAA");
  expect(document.querySelector("pre")).toBeNull();
  fireEvent.error(image);
  expect((await screen.findByRole("alert")).textContent).toContain("图片无法显示");
  fireEvent.click(screen.getByRole("button", { name: "重试" }));
  await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
  expect(await screen.findByRole("img", { name: "当前截图" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "关闭文件预览" }));
  expect(document.activeElement).toBe(reference);
});
