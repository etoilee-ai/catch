import { detailReader } from "./support/chatDetail";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ChatEntry } from "../src/api";
import { createFakeApi } from "./support/fakeApi";
import { Transcript } from "../src/features/projects/conversation/Transcript";
import { testData } from "./fixture";

import { renderWithProviders } from "./support/renderWithProviders";

vi.mock(
  "../src/features/projects/conversation/useTranscriptVirtualizer",
  () => import("./support/virtualizer"),
);
afterEach(cleanup);

const short = "````\nExit code 7\nQA160-7E8-SHORT\nSECOND-LINE\n````";
const first = "完整首段🌿\n".repeat(600);
const last = '第二段\n完整尾部🦋 "引号" \\literal\\path';
const nested = (text: string) => ({ type: "content", content: { type: "text", text } });
const native = (text: string) => ({ type: "text", text });
const diff = { type: "diff", path: "file.txt", oldText: "before", newText: "after" };

function show(
  output: string,
  format: ChatEntry["detail_format"] = undefined,
  mode: "compact" | "all" = "compact",
  kind: ChatEntry["kind"] = "tool",
  terminal?: ChatEntry["terminal"],
) {
  const api = createFakeApi(testData);
  const copy = vi.spyOn(api, "chatCopy");
  const load = vi.fn<(id: string) => Promise<string>>(async () => output);
  const entry: ChatEntry = {
    id: "tool",
    kind,
    title: "Run tests",
    text: kind === "tool" ? "bounded preview" : output,
    status: "failed",
    detail_bytes: kind === "tool" ? new TextEncoder().encode(output).length : 0,
    unavailable_bytes: 0,
    paths: [],
    at: null,
    detail_format: format,
    terminal,
  };
  const view = renderWithProviders(
    <Transcript
      entries={[entry]}
      agent="claude-code"
      mode={mode}
      ongoing={false}
      loadDetail={detailReader(load, entry)}
      files={{ agent: "claude-code", sessionId: "s1", runtimeId: "r1" }}
    />,
    { api },
  );
  return { ...view, copy, load };
}

for (const loaded of [false, true]) {
  it.each([
    { name: "short fenced native output", output: JSON.stringify([nested(short)]), expected: short },
    {
      name: "long Unicode output from multiple known block shapes",
      output: JSON.stringify([native(first), nested(last)]),
      expected: `${first}\n\n${last}`,
    },
  ])(
    `copies the full readable $name ${loaded ? "after" : "before"} expanding output`,
    async ({ output, expected }) => {
      const { copy, load } = show(output, undefined, loaded ? "all" : "compact");
      if (loaded) fireEvent.click(screen.getByRole("button", { name: "展开完整输出" }));
      await waitFor(() =>
        expect(screen.queryByRole("button", { name: "展开完整输出" }) === null).toBe(loaded),
      );
      fireEvent.click(screen.getByRole("button", { name: "复制（脱敏）" }));
      await waitFor(() => expect(copy).toHaveBeenCalledWith(expected));
      expect(load).toHaveBeenCalledTimes(1);
    },
  );
}

it.each([
  {
    name: "literal ACP-shaped JSON with extra fields and whitespace",
    output: ' \n[{"type":"content","content":{"type":"text","text":"hello"},"other":"needed"}]\n ',
    format: "text" as const,
  },
  { name: "literal diff-shaped JSON", output: ` \n${JSON.stringify([diff])}\n `, format: "text" as const },
  { name: "genuine diff blocks", output: JSON.stringify([diff]), format: undefined },
  { name: "mixed text and diff blocks", output: JSON.stringify([nested(short), diff]), format: undefined },
  { name: "unknown block types", output: '[{"type":"future","text":"keep unknown"}]', format: undefined },
  {
    name: "untyped content objects",
    output: '[{"content":{"text":"keep object"},"other":"needed"}]',
    format: undefined,
  },
  {
    name: "content blocks without an explicit nested text type",
    output: '[{"type":"content","content":{"text":"keep object"}}]',
    format: undefined,
  },
])("keeps $name intact when copying", async ({ output, format }) => {
  const { copy } = show(output, format);
  fireEvent.click(screen.getByRole("button", { name: "复制（脱敏）" }));
  await waitFor(() => expect(copy).toHaveBeenCalledWith(output));
});

it.each(["user", "assistant", "context"] as const)(
  "does not decode ACP-looking %s message text",
  async (kind) => {
    const output = JSON.stringify([nested(short)]);
    const { copy, load } = show(output, undefined, "all", kind);
    fireEvent.click(screen.getByRole("button", { name: "复制（脱敏）" }));
    await waitFor(() => expect(copy).toHaveBeenCalledWith(output));
    expect(load).not.toHaveBeenCalled();
  },
);

for (const loaded of [false, true]) {
  it(`decodes verified source blocks once ${loaded ? "after" : "before"} expansion`, async () => {
    const inner = JSON.stringify([diff]);
    const bodies = ["**literal**\r\n```ts\nfile.ts:3\n```", inner];
    const output = JSON.stringify(bodies.map((text) => ({ type: "input_text", text })));
    const { container, copy, load } = show(output, "source_text_blocks");
    if (loaded) fireEvent.click(screen.getByRole("button", { name: "展开完整输出" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "展开完整输出" }) === null).toBe(loaded));
    expect([...container.querySelectorAll(".message-text > pre")].map((node) => node.textContent)).toEqual(
      loaded ? bodies : ["bounded preview"],
    );
    expect(container.querySelector(".chat-diff, .markdown, a")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "复制（脱敏）" }));
    await waitFor(() => expect(copy).toHaveBeenCalledWith(bodies.join("\n\n")));
    expect(load).toHaveBeenCalledTimes(1);
  });
}

it.each([
  { output: '[{"type":"input_text","text":"unknown live block"}]', format: undefined },
  { output: '[{"type":"input_text","text":"literal string"}]', format: "text" as const },
  ...[
    [],
    [{ type: "input_text" }],
    [{ type: "input_text", text: 7 }],
    [
      { type: "input_text", text: "known" },
      { type: "future", text: "unknown", extra: "keep" },
    ],
  ].map((blocks) => ({ output: JSON.stringify(blocks), format: "source_text_blocks" as const })),
])("keeps unsupported source/live payload $output complete", async ({ output, format }) => {
  const { copy } = show(output, format);
  fireEvent.click(screen.getByRole("button", { name: "复制（脱敏）" }));
  await waitFor(() => expect(copy).toHaveBeenCalledWith(output));
});

it("keeps terminal stdout and exit facts separate while raw diagnostics copy retains the footer", async () => {
  const stdout = 'A\nB\n🌿\r\n{"exit_code":7,"signal":null}';
  const raw = stdout + '\n\n{"exit_code":7,"signal":null}';
  const { copy, load, container } = show(raw, "text", "all", "tool", {
    output_utf16: stdout.length,
    exit_code: 7,
  });
  expect(screen.getByText("退出码 7")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "展开完整输出" }));
  await waitFor(() => expect(container.querySelector(".message-text > pre")?.textContent).toBe(stdout));
  fireEvent.click(screen.getByRole("button", { name: "复制（脱敏）" }));
  await waitFor(() => expect(copy).toHaveBeenLastCalledWith(stdout));
  fireEvent.click(screen.getByText("原始诊断"));
  await waitFor(() => expect(container.querySelector(".tool-diagnostics pre")?.textContent).toBe(raw));
  fireEvent.click(screen.getByRole("button", { name: "复制原始诊断（脱敏）" }));
  await waitFor(() => expect(copy).toHaveBeenLastCalledWith(raw));
  expect(load).toHaveBeenCalledTimes(1);
});
