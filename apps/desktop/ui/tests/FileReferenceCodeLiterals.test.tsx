import { chatDetail } from "./support/chatDetail";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";

import { ApiProvider, type ChatEntry } from "../src/api";
import { createFakeApi } from "./support/fakeApi";
import { Transcript } from "../src/features/projects/conversation/Transcript";
import { LocaleProvider } from "../src/lib/LocaleProvider";
import { testData } from "./fixture";

vi.mock(
  "../src/features/projects/conversation/useTranscriptVirtualizer",
  () => import("./support/virtualizer"),
);
const show = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, "showModal");
beforeAll(() =>
  Object.defineProperty(HTMLDialogElement.prototype, "showModal", {
    configurable: true,
    value: function (this: HTMLDialogElement) {
      this.open = true;
    },
  }),
);
afterAll(() =>
  show
    ? Object.defineProperty(HTMLDialogElement.prototype, "showModal", show)
    : Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal"),
);
afterEach(cleanup);

const literals = [
  "console.log()",
  'console.log("src/view.tsx")',
  "object?.method()",
  "1.2.3",
  "v1.2.3-beta+4",
  "1.2.3-beta.1+build.7",
];
const filenames = ["v1.2-notes.md", "1.2.3-linux.tar.gz"];
const text = [...literals, ...filenames].map((value) => `\`${value}\``).join("，") + "。\n\n**原文**保留。";

it.each([
  [false, "assistant", "all"],
  [false, "assistant", "compact"],
  [true, "assistant", "all"],
  [true, "assistant", "compact"],
  [false, "user", "mine"],
  [true, "user", "mine"],
] as const)(
  "keeps code/version text inert and copy exact: live=%s kind=%s mode=%s",
  async (live, kind, mode) => {
    const api = createFakeApi(testData);
    const read = vi.spyOn(api, "chatReferencePreview").mockImplementation(() => new Promise(() => {}));
    const copy = vi.spyOn(api, "chatCopy");
    const client = new QueryClient();
    const entry: ChatEntry = {
      id: "code-literals",
      kind,
      text,
      title: "",
      status: "completed",
      detail_bytes: 0,
      unavailable_bytes: 0,
      paths: [],
      at: null,
    };
    const view = render(
      <LocaleProvider systemLanguage="zh">
        <ApiProvider api={api}>
          <QueryClientProvider client={client}>
            <Transcript
              entries={[entry]}
              agent="codex"
              mode={mode}
              ongoing={live}
              loadDetail={async () => chatDetail("")}
              files={{ agent: "codex", sessionId: "references", runtimeId: live ? "live" : null }}
              referenceScope={{
                agent: "codex",
                session_id: "references",
                runtime_id: live ? "live" : null,
                branch_id: null,
                cwd: "/w",
              }}
            />
          </QueryClientProvider>
        </ApiProvider>
      </LocaleProvider>,
    );
    try {
      const article = screen.getByRole("article");
      expect(
        within(article)
          .queryAllByRole("button", { name: /^预览文件：/u })
          .map((button) => button.textContent),
      ).toEqual(filenames);
      for (const literal of literals) {
        const code = within(article).getByText(literal);
        expect(code.tagName).toBe("CODE");
        fireEvent.click(code);
      }
      expect(read).not.toHaveBeenCalled();
      expect(screen.queryByRole("dialog")).toBeNull();
      fireEvent.click(within(article).getByRole("button", { name: "复制（脱敏）" }));
      await waitFor(() => expect(copy).toHaveBeenCalledExactlyOnceWith(text));
      expect(read).not.toHaveBeenCalled();
      for (const filename of filenames) {
        fireEvent.click(within(article).getByRole("button", { name: `预览文件：${filename}` }));
      }
      await waitFor(() => expect(read).toHaveBeenCalledTimes(filenames.length));
      expect(read.mock.calls.map(([, id, target, referenceKind]) => [id, target, referenceKind])).toEqual(
        filenames.map((filename) => [entry.id, filename, "inline_code"]),
      );
    } finally {
      view.unmount();
      client.clear();
    }
  },
);
