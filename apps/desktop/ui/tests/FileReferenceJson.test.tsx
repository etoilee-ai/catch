import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { ApiProvider, type ChatEntry } from "../src/api";
import { createFakeApi } from "./support/fakeApi";
import { ConversationPane } from "../src/features/projects/conversation/ConversationPane";
import { LocaleProvider } from "../src/lib/LocaleProvider";
import { testData } from "./fixture";

vi.mock(
  "../src/features/projects/conversation/useTranscriptVirtualizer",
  () => import("./support/virtualizer"),
);
afterEach(cleanup);

it.each([false, true])(
  "copies the complete native JSON reply without a file action: connected=%s",
  async (connected) => {
    const literal = '{"exit_code":42,"signal":null}';
    const raw = `\`${literal}\``;
    const entry: ChatEntry = {
      id: "native-json",
      kind: "assistant",
      reply_stage: "final",
      title: "",
      text: raw,
      status: "completed",
      detail_bytes: 0,
      unavailable_bytes: 0,
      paths: [],
      at: null,
    };
    const api = createFakeApi({
      ...testData,
      histories: [
        {
          agent: "codex",
          session_id: "references",
          cwd: "/w",
          source_available: true,
          notice: null,
          entries: [entry],
        },
      ],
      runtimes: connected
        ? [
            {
              runtime_id: "json-connected",
              session_id: "references",
              agent: "codex",
              cwd: "/w",
              phase: "ready",
              turn: 1,
              can_steer: false,
              streaming_entry_id: null,
              entries: [entry],
              requests: [],
              error: null,
              auth_required: false,
              stop_reason: "EndTurn",
            },
          ]
        : [],
    });
    const read = vi.spyOn(api, "chatReferencePreview");
    const copy = vi.spyOn(api, "chatCopy");
    const client = new QueryClient();
    const view = render(
      <LocaleProvider systemLanguage="zh">
        <ApiProvider api={api}>
          <QueryClientProvider client={client}>
            <ConversationPane
              agent="codex"
              sessionId="references"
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
      </LocaleProvider>,
    );
    try {
      await waitFor(() => expect(view.container.querySelector("code")?.textContent).toBe(literal));
      fireEvent.click(screen.getByRole("button", { name: "复制（脱敏）" }));
      await waitFor(() => expect(copy).toHaveBeenCalledExactlyOnceWith(raw));
      expect(screen.queryByRole("button", { name: /^预览文件：/u })).toBeNull();
      expect(read).not.toHaveBeenCalled();
    } finally {
      view.unmount();
      client.clear();
    }
  },
);
