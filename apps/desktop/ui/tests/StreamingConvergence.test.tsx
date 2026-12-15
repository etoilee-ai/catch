import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ApiProvider, type ChatDelta, type ChatSnapshot } from "../src/api";
import { LocaleProvider } from "../src/lib/LocaleProvider";
import { Transcript } from "../src/features/projects/conversation/Transcript";
import { applyChanges } from "../src/features/projects/conversation/updates";
import { MarkdownContent } from "../src/shared/MarkdownContent";
import packets from "../../../../crates/chat/src/tests/data/presentation-deltas.json";
import { testData } from "./fixture";
import { chatDetail } from "./support/chatDetail";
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

// Authored independently from the reducer packets; copy retains CRLF and authored escapes.
const original =
  "**Ready** `inline`\r\n\r\n```ts\r\nconst label = '🌿';\r\n```\r\n\r\n[escaped](https://example.test/a\\(b\\)) and note[^1].\r\n\r\n| Name | Value |\r\n| --- | --- |\r\n| alpha | 7 |\r\n\r\n[^1]: footnote body\r\n";

function semantic(root: HTMLElement) {
  const texts = (selector: string) => [...root.querySelectorAll(selector)].map((node) => node.textContent);
  const footnote = root.querySelector<HTMLAnchorElement>("a[data-footnote-ref]")!;
  const note = root.querySelector<HTMLElement>(`[id="${footnote.hash.slice(1)}"]`)!;
  const back = note.querySelector<HTMLAnchorElement>("a[data-footnote-backref]")!;
  expect(root.querySelector(`[id="${back.hash.slice(1)}"]`)).toBe(footnote);
  return {
    strong: texts("strong"),
    code: texts("code"),
    cells: texts("th, td"),
    link: root.querySelector('a[href^="https:"]')?.getAttribute("href"),
    note: note.textContent,
  };
}

it("converges real scalar-safe reducer deltas to static Markdown and preserves original copy at every prefix", async () => {
  const api = createFakeApi(testData);
  const copy = vi.spyOn(api, "chatCopy");
  const open = vi.spyOn(api, "openExternalUrl").mockResolvedValue(undefined);
  const client = new QueryClient();
  const page = (snapshot: ChatSnapshot) => (
    <LocaleProvider systemLanguage="zh">
      <ApiProvider api={api}>
        <QueryClientProvider client={client}>
          <Transcript
            entries={snapshot.entries}
            agent={snapshot.agent}
            mode="all"
            ongoing={snapshot.phase === "running"}
            streamingEntryId={snapshot.streaming_entry_id}
            loadDetail={async () => chatDetail("")}
            files={{ agent: snapshot.agent, sessionId: "session", runtimeId: snapshot.runtime_id }}
          />
        </QueryClientProvider>
      </ApiProvider>
    </LocaleProvider>
  );
  let snapshot: ChatSnapshot | undefined;
  const first = packets.markdown[0] as ChatDelta;
  snapshot = applyChanges(snapshot, first);
  const view = render(page(snapshot));
  for (const packet of packets.markdown) {
    snapshot = applyChanges(packet === packets.markdown[0] ? undefined : snapshot, packet as ChatDelta);
    view.rerender(page(snapshot));
    fireEvent.click(screen.getByRole("button", { name: "复制（脱敏）" }));
    await vi.waitFor(() => expect(copy).toHaveBeenLastCalledWith(snapshot!.entries[0]!.text));
    expect(original.startsWith(snapshot.entries[0]!.text)).toBe(true);
    expect(snapshot.entries[0]!.text).not.toMatch(/[\uD800-\uDBFF]$/u);
  }
  expect(snapshot!.entries[0]!.text).toBe(original);
  expect(snapshot!.streaming_entry_id).toBeNull();
  const staticView = render(
    <LocaleProvider systemLanguage="zh">
      <MarkdownContent text={original} onOpenLink={(url) => void api.openExternalUrl(url)} />
    </LocaleProvider>,
  );
  expect(semantic(view.container)).toEqual(semantic(staticView.container));
  expect(semantic(view.container).cells).toEqual(["Name", "Value", "alpha", "7"]);
  expect(semantic(view.container).code).toEqual(["inline", "const label = '🌿';\n"]);
  fireEvent.click(view.container.querySelector('a[href^="https:"]')!);
  expect(open).toHaveBeenCalledWith("https://example.test/a(b)");
  expect(copy).toHaveBeenLastCalledWith(original);
});
