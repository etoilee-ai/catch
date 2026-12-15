import { resolveChatDetail, type ChatDetailWire } from "../src/api/chat-detail";
import { chatDetail } from "./support/chatDetail";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import manifest from "../../../../fixtures/conversation-content/manifest.json";
import type { ChatDetail, ChatEntry } from "../src/api";
import { createFakeApi } from "./support/fakeApi";
import { Transcript } from "../src/features/projects/conversation/Transcript";
import { testData } from "./fixture";

import { renderWithProviders } from "./support/renderWithProviders";

vi.mock(
  "../src/features/projects/conversation/useTranscriptVirtualizer",
  () => import("./support/virtualizer"),
);
afterEach(cleanup);

interface Row {
  entry: Omit<ChatEntry, "id">;
  detail: ChatDetailWire | null;
  copy_text: string | null;
  full_texts?: string[];
  raw_copy_text?: string;
  diffs?: { path: string; oldText: string; newText: string }[];
}
interface Expected {
  source?: Row[];
  archive?: Row[];
  rows?: Row[];
}

const expectedFiles = import.meta.glob<Expected>("../../../../fixtures/conversation-content/**/*.json", {
  eager: true,
  import: "default",
});
const cases = [
  ...manifest.historyCases.flatMap((item) =>
    (["source", "archive"] as const).map((view) => ({ ...item, view })),
  ),
  ...manifest.replayCases.map((item) => ({ ...item, view: "rows" as const })),
];

function show(row: Row, agent: string, running: boolean) {
  const api = createFakeApi(testData);
  const copy = vi.spyOn(api, "chatCopy");
  const load = vi.fn<() => Promise<ChatDetail>>(async () => {
    if (row.detail === null) throw new Error("The corpus declares no available detail");
    return resolveChatDetail(row.detail);
  });
  const entry: ChatEntry = { ...row.entry, id: "corpus-entry" };
  const view = renderWithProviders(
    <Transcript
      entries={[entry]}
      agent={agent}
      mode="all"
      ongoing={running}
      loadDetail={load}
      files={{ agent, sessionId: "corpus", runtimeId: running ? "runtime" : null }}
    />,
    { api },
  );
  const tool = view.container.querySelector<HTMLDetailsElement>("details.message-tool");
  if (tool && !tool.open) fireEvent.click(tool.querySelector("summary")!);
  return { ...view, copy, load };
}

const views = cases.flatMap((item) => {
  const expected = expectedFiles[`../../../../fixtures/conversation-content/${item.expected}`];
  if (!expected?.[item.view]?.length) throw new Error(`${item.id}: content contract has no expected rows`);
  return expected[item.view]!.flatMap((row, index) =>
    [false, true].map((running) => ({
      row,
      agent: item.agent,
      running,
      label: `${item.id}/${item.view}/${index} (live: ${running})`,
    })),
  );
});

it.each(views.filter(({ row }) => row.copy_text === null))(
  "$label reports unavailable content without inventing full output or copy",
  ({ row, agent, running }) => {
    const { load } = show(row, agent, running);
    expect(screen.queryByRole("button", { name: "复制（脱敏）" })).toBeNull();
    expect(screen.queryByRole("button", { name: "展开完整输出" })).toBeNull();
    expect(load).not.toHaveBeenCalled();
  },
);

it.each(views.filter(({ row }) => row.copy_text !== null))(
  "$label copies complete declared text before expansion",
  async ({ row, agent, running }) => {
    const { copy, load } = show(row, agent, running);
    fireEvent.click(screen.getByRole("button", { name: "复制（脱敏）" }));
    await waitFor(() => expect(copy).toHaveBeenLastCalledWith(row.copy_text));
    expect(load).toHaveBeenCalledTimes(row.detail !== null && row.entry.detail_bytes > 0 ? 1 : 0);
  },
);

it.each(
  views.filter(({ row }) => row.entry.kind === "tool" && row.detail !== null && row.entry.detail_bytes > 0),
)("$label displays full detail and copies it after expansion", async ({ row, agent, running }) => {
  const { container, copy, load } = show(row, agent, running);
  fireEvent.click(screen.getByRole("button", { name: "展开完整输出" }));
  await waitFor(() => expect(screen.queryByRole("button", { name: "展开完整输出" })).toBeNull());
  expect([...container.querySelectorAll(".message-text > pre")].map((node) => node.textContent)).toEqual(
    row.full_texts ?? [row.detail?.raw],
  );
  expect([...container.querySelectorAll(".chat-diff strong")].map((node) => node.textContent)).toEqual(
    (row.diffs ?? []).map((diff) => diff.path),
  );
  await waitFor(() =>
    expect([...container.querySelectorAll(".chat-diff pre")].map((node) => node.textContent)).toEqual(
      (row.diffs ?? []).flatMap((diff) => [diff.oldText, diff.newText]),
    ),
  );
  fireEvent.click(screen.getByRole("button", { name: "复制（脱敏）" }));
  await waitFor(() => expect(copy).toHaveBeenLastCalledWith(row.copy_text));
  expect(load).toHaveBeenCalledTimes(1);
});

it.each(views.filter(({ row }) => row.raw_copy_text !== undefined))(
  "$label keeps the independently declared raw diagnostic copy including exit metadata",
  async ({ row, agent, running }) => {
    const { copy, load } = show(row, agent, running);
    fireEvent.click(screen.getByText("原始诊断"));
    fireEvent.click(screen.getByRole("button", { name: "复制原始诊断（脱敏）" }));
    await waitFor(() => expect(copy).toHaveBeenLastCalledWith(row.raw_copy_text));
    fireEvent.click(screen.getByRole("button", { name: "复制（脱敏）" }));
    await waitFor(() => expect(copy).toHaveBeenLastCalledWith(row.copy_text));
    expect(load).toHaveBeenCalledTimes(1);
  },
);

it.each(views.filter(({ row, running }) => row.detail !== null && !running))(
  "$label keeps the test detail builder equal to the core detail projection",
  ({ row }) => {
    expect(chatDetail(row.detail!.raw, row.entry)).toEqual(resolveChatDetail(row.detail!));
  },
);

vi.mock("../src/features/projects/conversation/PierreDiff", () => import("./support/plainDiff"));
