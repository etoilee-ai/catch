import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ChatEntry } from "../src/api";
import { Transcript } from "../src/features/projects/conversation/Transcript";
import { projectTranscript } from "../src/features/projects/conversation/transcriptRows";
import { workSummary } from "../src/features/projects/conversation/toolPresentation";
import { messages } from "../src/features/projects/conversation/messages";
import { testData } from "./fixture";
import { chatDetail } from "./support/chatDetail";
import { createFakeApi } from "./support/fakeApi";
import { renderWithProviders } from "./support/renderWithProviders";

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

function show(
  entries: ChatEntry[],
  api = createFakeApi(testData),
  loadDetail = async () => "",
  mode: "all" | "compact" = "all",
) {
  return renderWithProviders(
    <Transcript
      entries={entries}
      agent="claude-code"
      mode={mode}
      ongoing={false}
      loadDetail={async (id) =>
        chatDetail(
          await loadDetail(),
          entries.find((row) => row.id === id),
        )
      }
      files={{ agent: "claude-code", sessionId: "s1", runtimeId: "r1" }}
    />,
    { api },
  );
}

it("keeps a long provider command out of a folded tool heading and retains it in details", () => {
  const command = `cat > report.html <<'EOF'\n${"<div>report</div>\n".repeat(100)}EOF`;
  const { container } = show([entry("shell", "tool", { title: command, text: "", status: "completed" })]);
  const heading = container.querySelector("summary")!;
  expect(heading.textContent).toBe("工具调用");
  expect(container.querySelector("details")!.textContent).toContain(command);
});

it("makes a failed tool visible without requiring the user to open its error", () => {
  const { container } = show([
    entry("failed", "tool", { title: "SendUserFile", text: "File transfer failed", status: "failed" }),
  ]);
  expect(container.querySelector("details")!.open).toBe(true);
  expect(container.querySelector("summary")!.textContent).toContain("失败");
});

it("keeps completed work and earlier confirmed progress together while the latest progress stays visible", () => {
  const entries = [
    entry("user", "user"),
    entry("progress-1", "assistant", { reply_stage: "interim" }),
    entry("read", "tool", { status: "completed" }),
    entry("progress-2", "assistant", { reply_stage: "interim" }),
    entry("edit", "tool", { status: "completed" }),
    entry("latest", "assistant", { reply_stage: "interim" }),
    entry("running", "tool", { status: "in_progress" }),
  ];
  expect(projectTranscript(entries, [], "compact", true).map((row) => row.entries.map((e) => e.id))).toEqual([
    ["user"],
    ["progress-1", "read", "progress-2", "edit"],
    ["latest"],
    ["running"],
  ]);
});

it("keeps a completed turn's progress available in its work group", () => {
  const entries = [
    entry("user", "user"),
    entry("progress", "assistant"),
    entry("read", "tool", { status: "completed" }),
    entry("final", "assistant", { reply_stage: "final" }),
  ];
  expect(projectTranscript(entries, [], "compact", false).map((row) => row.entries.map((e) => e.id))).toEqual(
    [["user"], ["progress", "read"], ["final"]],
  );
});

it("uses typed action metadata for a single-line script and copies the full invocation through Rust", async () => {
  const api = createFakeApi(testData);
  const copy = vi.fn<typeof api.chatCopy>(api.chatCopy);
  const command = `printf '${"x".repeat(10000)}'`;
  const { container } = show(
    [
      entry("shell", "tool", {
        title: command,
        text: "",
        status: "completed",
        tool: { kind: "execute", name: "Bash", command },
      }),
    ],
    { ...api, chatCopy: copy },
  );
  expect(container.querySelector("summary")!.textContent).toBe(`运行命令 · printf '${"x".repeat(72)}…`);
  fireEvent.click(screen.getByText("原始调用"));
  fireEvent.click(screen.getByRole("button", { name: "复制调用（脱敏）" }));
  await waitFor(() => expect(copy).toHaveBeenCalledWith(`Bash\n\n${command}`));
});

it("keeps the progress count beside writes when a work log has no tools", () => {
  const write = (id: string) => entry(id, "notice", { paths: [`/tmp/${id}`] });
  expect(
    workSummary([entry("progress", "assistant"), entry("thought", "thought"), write("a.rs")], messages.zh),
  ).toBe("2 条进展 · 写入 1 个文件");
  expect(workSummary([write("a.rs"), write("b.rs")], messages.zh)).toBe("写入 2 个文件");
});

it("counts tool invocations without counting grouped progress as tools", () => {
  const entries = [
    entry("progress", "assistant"),
    entry("read", "tool", { tool: { kind: "read" } }),
    entry("shell", "tool", { tool: { kind: "execute" } }),
  ];
  expect(workSummary(entries, messages.zh)).toBe("读取文件 1 次 · 运行命令 1 次");
  expect(workSummary([entry("progress", "assistant"), entry("read", "tool")], messages.zh)).toBe(
    "1 次工具调用",
  );
});

it("reveals a matched tool separately from its collapsed work group", () => {
  const entries = [
    entry("user", "user"),
    entry("read", "tool", { status: "completed" }),
    entry("match", "tool", { status: "completed" }),
    entry("final", "assistant", { reply_stage: "final" }),
  ];
  const rows = projectTranscript(entries, [], "compact", false, "match");
  expect(rows.find((row) => row.id === "match")?.toolRun).toBeUndefined();
  expect(rows.find((row) => row.id === "match")?.entries.map((e) => e.id)).toEqual(["match"]);
});

it("never folds an earlier explicitly final reply into work", () => {
  const entries = [
    entry("user", "user"),
    entry("final-1", "assistant", { reply_stage: "final" }),
    entry("read", "tool", { status: "completed" }),
    entry("final-2", "assistant", { reply_stage: "final" }),
  ];
  const rows = projectTranscript(entries, [], "compact", false);
  expect(
    rows.filter((row) => row.entries.some((e) => e.reply_stage === "final")).every((row) => !row.toolRun),
  ).toBe(true);
});

const rawDiff = '[{"type":"diff","path":"file.txt","oldText":"before","newText":"after"}]';

it.each([' \n[{"content":{"text":"hello"},"other":"needed"}]\n ', rawDiff])(
  "keeps explicitly textual JSON-shaped output intact in full output and copy: %j",
  async (output) => {
    const api = createFakeApi(testData);
    const copy = vi.spyOn(api, "chatCopy");
    const { container } = show(
      [
        entry("terminal", "tool", {
          text: "tail",
          status: "failed",
          detail_bytes: output.length,
          detail_format: "text",
        }),
      ],
      api,
      async () => output,
    );
    fireEvent.click(screen.getByRole("button", { name: "展开完整输出" }));
    await waitFor(() => expect(container.querySelector(".message-text > pre")?.textContent).toBe(output));
    expect(container.querySelector(".chat-diff")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "复制（脱敏）" }));
    await waitFor(() => expect(copy).toHaveBeenCalledWith(output));
  },
);

it("keeps a genuine ACP diff structured when no plain-text format is declared", async () => {
  const { container } = show(
    [entry("edit", "tool", { text: "tail", status: "failed", detail_bytes: rawDiff.length })],
    createFakeApi(testData),
    async () => rawDiff,
  );
  fireEvent.click(screen.getByRole("button", { name: "展开完整输出" }));
  await waitFor(() => expect(container.querySelector(".chat-diff")).toBeTruthy());
  expect(container.querySelector(".chat-diff strong")?.textContent).toBe("file.txt");
  await waitFor(() =>
    expect([...container.querySelectorAll(".chat-diff pre")].map((pre) => pre.textContent)).toEqual([
      "before",
      "after",
    ]),
  );
});

it.each([false, true])(
  "shows an explicit native text block while respecting the plain-text flag: %s",
  async (plainText) => {
    const nativeText = "  command failed\nkeep original whitespace\n  ";
    const output = JSON.stringify([{ type: "text", text: nativeText }]);
    const api = createFakeApi(testData);
    const copy = vi.spyOn(api, "chatCopy");
    const { container } = show(
      [
        entry("native-text", "tool", {
          text: "preview",
          status: "failed",
          detail_bytes: output.length,
          ...(plainText ? { detail_format: "text" as const } : {}),
        }),
      ],
      api,
      async () => output,
    );
    fireEvent.click(screen.getByRole("button", { name: "展开完整输出" }));
    await waitFor(() =>
      expect(container.querySelector(".message-text > pre")?.textContent).toBe(
        plainText ? output : nativeText,
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: "复制（脱敏）" }));
    await waitFor(() => expect(copy).toHaveBeenCalledWith(plainText ? output : nativeText));
  },
);

it("renders three original tool batches around authored progress without changing outer counts", async () => {
  const tools = (from: number, count: number, kind: "execute" | "read" = "execute") =>
    Array.from({ length: count }, (_, index) =>
      entry(`tool-${from + index}`, "tool", {
        text: `output ${from + index}`,
        status: "completed",
        tool: { kind },
      }),
    );
  const entries = [
    entry("user", "user"),
    ...tools(0, 5),
    entry("progress-a", "assistant", { text: "**第一段进展**", reply_stage: "interim" }),
    ...tools(5, 6),
    entry("progress-b", "assistant", { text: "第二段进展", reply_stage: "interim" }),
    ...tools(11, 3),
    ...tools(14, 2, "read"),
    entry("final", "assistant", { reply_stage: "final" }),
  ];
  const view = show(entries, createFakeApi(testData), async () => "", "compact");
  const group = view.container.querySelector<HTMLDetailsElement>("details.tool-run")!;
  expect(group.querySelector("summary")!.textContent).toBe("工作过程运行命令 14 次 · 读取文件 2 次");
  fireEvent.click(group.querySelector("summary")!);
  await waitFor(() => expect(group.open).toBe(true));
  expect([...group.querySelectorAll(".work-batch-heading")].map((node) => node.textContent)).toEqual([
    "工具批次 · 运行命令 5 次",
    "工具批次 · 运行命令 6 次",
    "工具批次 · 运行命令 3 次 · 读取文件 2 次",
  ]);
  const children = [...group.querySelector(".tool-run-entries")!.children];
  expect(children.map((node) => node.tagName)).toEqual([
    "H2",
    ...Array(5).fill("DETAILS"),
    "ARTICLE",
    "H2",
    ...Array(6).fill("DETAILS"),
    "ARTICLE",
    "H2",
    ...Array(5).fill("DETAILS"),
  ]);
  expect(group.querySelector("strong")?.textContent).toBe("第一段进展");
  expect(children[6]!.textContent).toContain("第一段进展");
  expect(children[14]!.textContent).toContain("第二段进展");
  expect(screen.getByText("final").closest("details.tool-run")).toBeNull();
});

vi.mock("../src/features/projects/conversation/PierreDiff", () => import("./support/plainDiff"));

it("folds a recovered failure into the work log as one marked line", async () => {
  const { container } = show(
    [
      entry("user", "user"),
      entry("failed", "tool", {
        text: "",
        status: "failed",
        terminal: { output_utf16: 0, exit_code: 1 },
        tool: { kind: "execute", command: "npm test\nnpm run lint" },
      }),
      entry("retry", "tool", { status: "completed", tool: { kind: "execute", command: "npm test" } }),
      entry("reply", "assistant", { reply_stage: "final" }),
    ],
    createFakeApi(testData),
    async () => "",
    "compact",
  );
  const run = container.querySelector<HTMLDetailsElement>("details.tool-run")!;
  expect(run.querySelector("summary")!.textContent).toBe("工作过程运行命令 2 次 · 1 次失败，已继续");
  fireEvent.click(run.querySelector("summary")!);
  await waitFor(() => expect(run.querySelector("details.message-tool[data-failed]")).not.toBeNull());
  const failed = run.querySelector<HTMLDetailsElement>("details.message-tool[data-failed]")!;
  expect(failed.open).toBe(false);
  expect(failed.querySelector("summary")!.textContent).toBe("运行命令 · npm test · 失败");
});

it("counts written files in the work log and names each by its file name", async () => {
  const path = "/private/tmp/catch-worktree/crates/store/src/index.rs";
  const { container } = show(
    [
      entry("user", "user"),
      entry("edit", "tool", { status: "completed", tool: { kind: "execute", command: "cargo fmt" } }),
      entry("written", "notice", { text: path, paths: [path] }),
      entry("reply", "assistant", { reply_stage: "final" }),
    ],
    createFakeApi(testData),
    async () => "",
    "compact",
  );
  const run = container.querySelector<HTMLDetailsElement>("details.tool-run")!;
  expect(run.querySelector("summary")!.textContent).toBe("工作过程运行命令 1 次 · 写入 1 个文件");
  fireEvent.click(run.querySelector("summary")!);
  await waitFor(() =>
    expect(run.querySelectorAll(".tool-run-entries > details.message-tool")).toHaveLength(2),
  );
  const headings = [...run.querySelectorAll(".tool-run-entries > details.message-tool > summary")].map(
    (node) => node.textContent,
  );
  expect(headings).toEqual(["运行命令 · cargo fmt", "写入文件 · index.rs"]);
  expect([...run.querySelectorAll(".work-batch-heading")].map((node) => node.textContent)).toEqual([
    "工具批次 · 运行命令 1 次 · 写入 1 个文件",
  ]);
});

it("labels folded progress as messages in English", () => {
  expect(workSummary([entry("one", "assistant"), entry("two", "assistant")], messages.en)).toBe(
    "2 progress messages",
  );
});
