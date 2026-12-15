import { resolveChatDetail, type ChatDetailWire } from "../src/api/chat-detail";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import manifest from "../../../../fixtures/conversation-content/manifest.json";
import { ApiProvider, type ChatDetail, type ChatEntry } from "../src/api";
import { Transcript } from "../src/features/projects/conversation/Transcript";
import { LocaleProvider } from "../src/lib/LocaleProvider";
import { testData } from "./fixture";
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
type Row = {
  entry: Omit<ChatEntry, "id">;
  detail: ChatDetailWire | null;
  copy_text: string | null;
  full_texts?: string[];
  diffs?: { path: string; oldText: string; newText: string }[];
};
type Expected = { source?: Row[]; archive?: Row[]; rows?: Row[] };
const files = import.meta.glob<Expected>("../../../../fixtures/conversation-content/**/*.json", {
  eager: true,
  import: "default",
});
const cases = [
  ...manifest.historyCases.flatMap((item) =>
    (["source", "archive"] as const).map((view) => ({ ...item, view })),
  ),
  ...manifest.replayCases.map((item) => ({ ...item, view: "rows" as const })),
];

it.each(cases)(
  "$id/$view retains the complete compact sequence, detail interpretation and original copy",
  async (item) => {
    const expected = files[`../../../../fixtures/conversation-content/${item.expected}`]![item.view]!;
    const entries = expected.map((row, index): ChatEntry => ({ ...row.entry, id: `corpus-${index}` }));
    const api = createFakeApi(testData);
    const copy = vi.spyOn(api, "chatCopy");
    const load = vi.fn<(id: string) => Promise<ChatDetail>>(async (id) => {
      const row = expected[Number(id.slice(7))]!;
      if (row.detail === null) throw new Error("Corpus declares unavailable output");
      return resolveChatDetail(row.detail);
    });
    const view = render(
      <LocaleProvider systemLanguage="zh">
        <ApiProvider api={api}>
          <QueryClientProvider client={new QueryClient()}>
            <Transcript
              entries={entries}
              agent={item.agent}
              mode="compact"
              ongoing={false}
              loadDetail={load}
              files={{ agent: item.agent, sessionId: "corpus", runtimeId: null }}
            />
          </QueryClientProvider>
        </ApiProvider>
      </LocaleProvider>,
    );
    for (const group of view.container.querySelectorAll<HTMLDetailsElement>("details.tool-run")) {
      fireEvent.click(group.querySelector("summary")!);
      await waitFor(() => expect(group.open).toBe(true));
    }
    // Reading the actual leaf siblings verifies the rendered order without using the batching helper.
    const leaves = [...view.container.querySelectorAll<HTMLElement>(".transcript-row")].flatMap((row) => {
      const work = row.querySelector(".tool-run-entries");
      return work
        ? [...work.children].filter((child) => !child.classList.contains("work-batch-heading"))
        : [...row.children].filter((child) => !child.classList.contains("message-day")).slice(0, 1);
    });
    expect(leaves).toHaveLength(expected.length);
    for (const [index, row] of expected.entries()) {
      const leaf = leaves[index] as HTMLElement;
      if (leaf.tagName === "DETAILS" && !(leaf as HTMLDetailsElement).open)
        fireEvent.click(leaf.querySelector("summary")!);
      const scope = within(leaf);
      const copyButton = scope.queryByRole("button", { name: "复制（脱敏）" });
      if (row.copy_text === null) {
        assertUnavailable(leaf);
        continue;
      }
      const expand = scope.queryByRole("button", { name: "展开完整输出" });
      if (expand) {
        fireEvent.click(expand);
        await waitFor(() => assertLoaded(leaf));
        assertFull(leaf, row);
      }
      fireEvent.click(copyButton!);
      await waitFor(() => expect(copy).toHaveBeenLastCalledWith(row.copy_text));
    }
    expect(load.mock.calls.map(([id]) => id)).toEqual(
      expected.flatMap((row, index) =>
        row.detail !== null && row.entry.detail_bytes > 0 && row.copy_text !== null
          ? [`corpus-${index}`]
          : [],
      ),
    );
  },
);

function assertUnavailable(leaf: HTMLElement) {
  expect(within(leaf).queryByRole("button", { name: "复制（脱敏）" })).toBeNull();
  expect(within(leaf).queryByRole("button", { name: "展开完整输出" })).toBeNull();
}
function assertLoaded(leaf: HTMLElement) {
  expect(within(leaf).queryByRole("button", { name: "展开完整输出" })).toBeNull();
}
function assertFull(leaf: HTMLElement, row: Row) {
  expect([...leaf.querySelectorAll(".message-text > pre")].map((node) => node.textContent)).toEqual(
    row.full_texts ?? [row.detail?.raw],
  );
  expect([...leaf.querySelectorAll(".chat-diff strong")].map((node) => node.textContent)).toEqual(
    (row.diffs ?? []).map((diff) => diff.path),
  );
}
