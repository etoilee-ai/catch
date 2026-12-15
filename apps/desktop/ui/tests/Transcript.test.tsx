import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ApiProvider, type ChatDetail, type ChatEntry, type ChatHistory } from "../src/api";
import { testData } from "./fixture";
import { ConversationPane } from "../src/features/projects/conversation/ConversationPane";
import { Transcript } from "../src/features/projects/conversation/Transcript";
import { ToolContent } from "../src/features/projects/conversation/ToolContent";
import { LocaleProvider } from "../src/lib/LocaleProvider";

// jsdom has no viewport measurements. Exercise output behavior with all transcript rows visible.
import { chatDetail } from "./support/chatDetail";
import { createFakeApi, type FakeData } from "./support/fakeApi";
import { renderWithProviders } from "./support/renderWithProviders";
import { expectTechnicalDetails, sentenceText } from "./support/technicalDetails";

vi.mock(
  "../src/features/projects/conversation/useTranscriptVirtualizer",
  () => import("./support/virtualizer"),
);

afterEach(cleanup);

it.each(["[]", " \n[\n]\n "])("keeps an empty-array command output verbatim: %j", (text) => {
  const { container } = render(
    <LocaleProvider systemLanguage="zh">
      <ToolContent detail={chatDetail(text)} />
    </LocaleProvider>,
  );
  expect(container.querySelector("pre")?.textContent).toBe(text);
});

it.each([
  ["compact", false],
  ["all", false],
  ["all", true],
] as const)(
  "shows emphasis and opens web links and footnotes in %s mode (running: %s)",
  async (mode, running) => {
    const api = createFakeApi(testData);
    const openExternalUrl = vi.fn<typeof api.openExternalUrl>().mockResolvedValue(undefined);
    const pullRequest = "https://github.com/example/catch/pull/72";
    const guide = "https://example.test/guide";
    const entry = {
      title: "",
      status: "completed",
      detail_bytes: 0,
      unavailable_bytes: 0,
      paths: [],
      at: null,
    };
    renderWithProviders(
      <Transcript
        entries={[
          {
            ...entry,
            id: "prompt",
            kind: "user",
            text: `请看 ${guide} 和脚注[^1]。<!-- 提示词原话 -->\n\n[^1]: 提示说明`,
          },
          {
            ...entry,
            id: "answer",
            kind: "assistant",
            reply_stage: "final",
            text: `已开 [PR #72 · 让会话浏览保持稳定][pr]，**可以 review**。详见[本地文件](./report.md)和脚注[^1]。<!-- 回复注释 -->\n\n[pr]: ${pullRequest}\n[^1]: 回复说明`,
          },
        ]}
        agent="codex"
        mode={mode}
        ongoing={running}
        loadDetail={async () => chatDetail("")}
        files={{ agent: "codex", sessionId: "s1", runtimeId: running ? "r1" : null }}
      />,
      { api: { ...api, openExternalUrl } },
    );

    const pr = screen.getByRole("link", { name: "PR #72 · 让会话浏览保持稳定" });
    const source = screen.getByRole("link", { name: guide });
    expect(pr.getAttribute("href")).toBe(pullRequest);
    expect(source.getAttribute("href")).toBe(guide);
    expect(screen.getByText("可以 review").tagName).toBe("STRONG");
    expect(screen.getByText("本地文件").closest("a")).toBeNull();

    const [prompt, answer] = screen.getAllByRole("article");
    expect(prompt!.textContent).toContain("<!-- 提示词原话 -->");
    expect(answer!.textContent).not.toContain("回复注释");
    const promptReference = within(prompt!).getByRole("link", { name: "1" });
    const answerReference = within(answer!).getByRole("link", { name: "1" });
    const answerNote = screen.getByText("回复说明").closest("li")!;
    const back = within(answerNote).getByRole("link", { name: "返回脚注引用 1" });
    const scrollIntoView = vi.fn<HTMLElement["scrollIntoView"]>();
    Object.assign(answerNote, { scrollIntoView });
    Object.assign(answerReference, { scrollIntoView });
    expect(promptReference.getAttribute("href")).toBe(`#${screen.getByText("提示说明").closest("li")?.id}`);
    expect(answerReference.getAttribute("href")).toBe(`#${answerNote.id}`);
    expect(promptReference.getAttribute("href")).not.toBe(answerReference.getAttribute("href"));
    expect(document.getElementById(answerReference.getAttribute("aria-describedby")!)).toBe(
      within(answer!).getByRole("heading", { name: "脚注" }),
    );
    expect(back.getAttribute("href")).toBe(`#${answerReference.id}`);
    fireEvent.click(answerReference);
    expect(document.activeElement).toBe(answerNote);
    fireEvent.click(back);
    expect(document.activeElement).toBe(answerReference);
    expect(scrollIntoView).toHaveBeenCalledTimes(2);

    fireEvent.click(pr);
    fireEvent.click(source);
    expect(openExternalUrl.mock.calls).toEqual([[pullRequest], [guide]]);

    openExternalUrl.mockRejectedValueOnce(new Error("浏览器不可用"));
    fireEvent.click(pr);
    expect(sentenceText(await screen.findByRole("alert"))).toBe("无法打开链接");
    expectTechnicalDetails("浏览器不可用");
  },
);

it("refreshes expanded output after a tool update and copies the current version", async () => {
  const api = createFakeApi(testData);
  const copy = vi.fn<typeof api.chatCopy>(api.chatCopy);
  let output = "first complete output";
  const loadDetail = vi.fn<() => Promise<ChatDetail>>(async () => chatDetail(output));
  const entry: ChatEntry = {
    id: "tool-1",
    kind: "tool",
    title: "compile",
    text: "first tail",
    status: "failed",
    detail_bytes: output.length,
    unavailable_bytes: 0,
    paths: [],
    at: null,
  };
  const client = new QueryClient();
  const page = (current: ChatEntry) => (
    <LocaleProvider systemLanguage="zh">
      <ApiProvider api={{ ...api, chatCopy: copy }}>
        <QueryClientProvider client={client}>
          <Transcript
            entries={[current]}
            agent="codex"
            mode="all"
            ongoing={false}
            loadDetail={loadDetail}
            files={{ agent: "codex", sessionId: "s1", runtimeId: "r1" }}
          />
        </QueryClientProvider>
      </ApiProvider>
    </LocaleProvider>
  );
  const { rerender } = render(page(entry));
  expect(screen.getByText("失败", { exact: false }).closest("details")?.open).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "展开完整输出" }));
  expect(await screen.findByText(output)).toBeTruthy();
  output = "updated complete output";
  rerender(page({ ...entry, text: "updated tail", detail_bytes: output.length }));
  expect(screen.getByText("first complete output")).toBeTruthy();
  expect(screen.queryByText("updated tail")).toBeNull();
  expect(screen.getByText(/当前显示上次读取的输出/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "复制（脱敏）" }));
  await waitFor(() => expect(copy).toHaveBeenCalledWith(output));
  expect((await screen.findByRole("status")).textContent).toBe("已复制");
  expect(await screen.findByText(output)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "展开完整输出" })).toBeNull();
  expect(loadDetail).toHaveBeenCalledTimes(2);
});

it("opens file actions for the file beside the menu and keeps the history in the transcript", async () => {
  const api = createFakeApi(testData);
  const reveal = vi.fn<typeof api.chatRevealFile>(async () => {});
  const history = vi.fn<typeof api.chatFileHistory>(async () => "a1b2c3 Update app");
  const files = { agent: "codex", sessionId: "s1", runtimeId: "r1" };
  const path = "/w/src/app.ts";
  renderWithProviders(
    <Transcript
      entries={[
        {
          id: "tool-file",
          kind: "tool",
          title: "edit",
          text: "failed",
          status: "failed",
          detail_bytes: 0,
          unavailable_bytes: 0,
          paths: [path],
          at: null,
        },
      ]}
      agent={files.agent}
      mode="all"
      ongoing={false}
      loadDetail={async () => chatDetail("")}
      files={files}
    />,
    { api: { ...api, chatRevealFile: reveal, chatFileHistory: history } },
  );
  expect(screen.getByText("工具调用").closest("details")?.open).toBe(true);
  const menu = screen.getByRole("button", { name: `${path} 的文件操作` });
  fireEvent.click(menu);
  fireEvent.click(screen.getByRole("menuitem", { name: "查看 Git 历史" }));
  expect(await screen.findByText("a1b2c3 Update app")).toBeTruthy();
  expect(history).toHaveBeenCalledWith(files.agent, files.sessionId, files.runtimeId, path);
  expect(document.activeElement).toBe(menu);
  fireEvent.click(menu);
  fireEvent.click(screen.getByRole("menuitem", { name: "在文件夹中显示" }));
  await waitFor(() =>
    expect(reveal).toHaveBeenCalledWith(files.agent, files.sessionId, files.runtimeId, path),
  );
});

it("puts an artifact's card under the write, not a later read, and keeps cards nothing mentions", () => {
  const report = "/w/report.md";
  const entry = (id: string, kind: ChatEntry["kind"], title: string, at: number, paths: string[] = []) =>
    ({
      id,
      kind,
      title,
      text: "",
      status: "completed",
      detail_bytes: 0,
      unavailable_bytes: 0,
      paths,
      at,
    }) as ChatEntry;
  const artifact = testData.artifacts?.[0];
  // A tool's entry carries the time of its result, a moment after the file was written.
  const written = { ...artifact!, path: report, title: "报告", written_at: 1_000 };
  const unmentioned = { ...artifact!, path: "/w/other.md", title: "别处写的", written_at: 1_500 };
  renderWithProviders(
    <Transcript
      entries={[
        entry("write", "tool", "Write report.md", 1_005, [report]),
        entry("said", "assistant", "", 1_100),
        entry("read", "tool", "Read report.md", 2_000, [report]),
      ]}
      agent="claude-code"
      mode="all"
      ongoing={false}
      loadDetail={async () => chatDetail("")}
      files={{ agent: "claude-code", sessionId: "s1", runtimeId: null }}
      artifacts={[written, unmentioned]}
      onPreview={() => {}}
    />,
    { api: createFakeApi(testData) },
  );
  const row = (text: string) => screen.getByText(text).closest(".transcript-row");
  expect(row("Write report.md")?.textContent).toContain("报告");
  expect(row("Read report.md")?.textContent).not.toContain("报告");
  expect(row("Read report.md")?.textContent).toContain("别处写的");
});

function imageEntry(id: string, fields: Partial<ChatEntry>): ChatEntry {
  return {
    id,
    kind: "image",
    title: "",
    text: "",
    status: "",
    detail_bytes: 128,
    unavailable_bytes: 0,
    paths: [],
    at: null,
    ...fields,
  };
}

function renderImages(
  entries: ChatEntry[],
  loadDetail: (id: string) => Promise<ChatDetail>,
  runtimeId: string | null = null,
) {
  return renderWithProviders(
    <Transcript
      entries={entries}
      agent="codex"
      mode="mine"
      ongoing={false}
      loadDetail={loadDetail}
      files={{ agent: "codex", sessionId: "images", runtimeId }}
    />,
    { api: createFakeApi(testData) },
  );
}

it("keeps user images with their message in the user-only view and never requests assistant images there", async () => {
  const load = vi.fn<(id: string) => Promise<ChatDetail>>(async () =>
    chatDetail(JSON.stringify({ mimeType: "image/png", data: "aGVsbG8=" }), { kind: "image" }),
  );
  renderImages(
    [
      imageEntry("prompt", { kind: "user", text: "请看截图", detail_bytes: 0 }),
      imageEntry("attachment", { title: "用户截图", image: { sender: "user", message_id: "prompt" } }),
      imageEntry("answer", { kind: "assistant", text: "这是我的回复", detail_bytes: 0 }),
      imageEntry("other", { title: "Agent 截图", image: { sender: "assistant", message_id: "answer" } }),
    ],
    load,
  );
  const image = await screen.findByRole("button", { name: "查看原图：用户截图" });
  const message = screen.getByText("请看截图").closest("article");
  expect(image.closest("article")).toBe(message);
  expect(screen.getAllByRole("article")).toEqual([message]);
  expect(screen.getAllByRole("button", { name: "查看原图：用户截图" })).toEqual([image]);
  expect(screen.queryByText("这是我的回复")).toBeNull();
  expect(load.mock.calls).toEqual([["attachment"]]);
});

it("shows useful fallbacks for unavailable images, unsupported output and unscoped URLs", async () => {
  const load = vi.fn<(id: string) => Promise<ChatDetail>>(async () =>
    chatDetail(JSON.stringify({ mimeType: "image/png", data: "https://example.test/a" }), {
      kind: "image",
    }),
  );
  renderImages(
    [
      imageEntry("lost", { title: "归档图片", image: { sender: "user" }, unavailable_bytes: 128 }),
      imageEntry("large", {
        title: "大图",
        image: { sender: "user" },
        status: "too_large",
        detail_bytes: 0,
        unavailable_bytes: 16 * 1024 * 1024 + 1,
      }),
      imageEntry("unsupported", {
        title: "未知格式",
        image: { sender: "user" },
        status: "unsupported_image",
        detail_bytes: 0,
      }),
      imageEntry("malformed", {
        title: "损坏图片",
        image: { sender: "user" },
        status: "malformed_image",
        detail_bytes: 0,
      }),
      imageEntry("unknown", { title: "异常图片", image: { sender: "user" } }),
    ],
    load,
  );
  expect(screen.getByText("原始图片不可用")).toBeTruthy();
  expect(screen.getByText("图片太大，无法预览")).toBeTruthy();
  await waitFor(() => expect(screen.getAllByText("图片格式不受支持或内容已损坏")).toHaveLength(3));
  expect(screen.queryByRole("img")).toBeNull();
  expect(load.mock.calls).toEqual([["unknown"]]);
});

it("refreshes conversation history and previews the attachment using its new scoped locator", async () => {
  const owner = imageEntry("prompt", { kind: "user", text: "请看截图", detail_bytes: 0 });
  const attachment = imageEntry("source/old/attachment", {
    title: "用户截图",
    image: { sender: "user", message_id: owner.id },
  });
  const refreshed = { ...attachment, id: "source/new/attachment" };
  const history: ChatHistory = {
    agent: "codex",
    session_id: "images",
    cwd: null,
    notice: null,
    source_available: true,
    entries: [owner, attachment],
  };
  // The fake reads the image of an entry of the history the data holds now; the image itself is
  // projected from its recorded JSON by the detail builder.
  const data: FakeData = {
    ...testData,
    histories: [history],
    imageDetails: { [refreshed.id]: JSON.stringify({ mimeType: "image/png", data: "aGVsbG8=" }) },
  };
  const api = createFakeApi(data);
  // The agent rewrites its record right after the first read: the attachment has a new locator, so
  // reading the old one finds no such entry.
  const read = api.chatHistory;
  api.chatHistory = async (...args) => {
    const answer = await read(...args);
    data.histories = [{ ...history, entries: [owner, refreshed] }];
    return answer;
  };
  renderWithProviders(
    <ConversationPane
      agent="codex"
      sessionId="images"
      span=""
      artifacts={[]}
      onPreview={() => {}}
      onConnected={() => {}}
      onFocusRuntimeChange={() => {}}
      onSessionKnown={() => {}}
      onClose={() => {}}
    />,
    { api },
  );
  const error = await screen.findByText(/^图片读取失败/);
  expect(error.closest("article")).toBe(screen.getByText("请看截图").closest("article"));
  expect(screen.queryByRole("img")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "刷新历史记录" }));
  const preview = await screen.findByRole("button", { name: "查看原图：用户截图" });
  expect(preview.closest("article")).toBe(screen.getByText("请看截图").closest("article"));
  expect(api.callsOf("chatHistory")).toEqual([
    ["codex", "images"],
    ["codex", "images"],
  ]);
  expect(api.callsOf("chatHistoryImage")).toEqual([
    ["codex", "images", attachment.id, undefined],
    ["codex", "images", refreshed.id, undefined],
  ]);
});

it("retries a transient live image read within the same runtime", async () => {
  const load = vi
    .fn<(id: string) => Promise<ChatDetail>>()
    .mockRejectedValueOnce(new Error("Could not read live image."))
    .mockResolvedValue(
      chatDetail(JSON.stringify({ mimeType: "image/png", data: "aGVsbG8=" }), { kind: "image" }),
    );
  renderImages([imageEntry("live-image", { title: "用户截图", image: { sender: "user" } })], load, "runtime");
  fireEvent.click(await screen.findByRole("button", { name: "重新读取" }));
  expect(await screen.findByRole("button", { name: "查看原图：用户截图" })).toBeTruthy();
  expect(load.mock.calls).toEqual([["live-image"], ["live-image"]]);
});

it.each(["all", "mine"] as const)(
  "keeps carried context and automated tasks apart from what the user said (%s)",
  (mode) => {
    const base = { title: "", status: "", detail_bytes: 0, unavailable_bytes: 0, paths: [], at: null };
    renderWithProviders(
      <Transcript
        entries={[
          { ...base, id: "context", kind: "context", text: "# 接着这个对话继续\n\n用户：修复登录页" },
          { ...base, id: "task", kind: "task", text: "检查测试结果" },
          { ...base, id: "prompt", kind: "user", text: "再补一个测试" },
        ]}
        agent="claude-code"
        mode={mode}
        ongoing={false}
        loadDetail={async () => chatDetail("")}
        files={{ agent: "claude-code", sessionId: "s1", runtimeId: null }}
      />,
      { api: createFakeApi(testData) },
    );
    expect(screen.getAllByRole("article").map((said) => said.textContent)).toEqual([
      expect.stringContaining("再补一个测试"),
    ]);
    // Folded in the full transcript; absent from what the user said.
    for (const label of ["接力上下文", "自动任务"]) {
      const folded = screen.queryByText(label)?.closest("details")?.open ?? null;
      expect(folded).toBe(mode === "mine" ? null : false);
    }
  },
);
