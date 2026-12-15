import { chatDetail } from "./support/chatDetail";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ApiProvider, type ChatEntry } from "../src/api";
import { createFakeApi } from "./support/fakeApi";
import { LocaleProvider } from "../src/lib/LocaleProvider";
import { MessageImage } from "../src/features/projects/conversation/MessageImage";
import { readConversationDetail } from "../src/features/projects/conversation/conversationReadModel";
import { testData } from "./fixture";
import { expectTechnicalDetails } from "./support/technicalDetails";

afterEach(cleanup);

it("explains a frozen source locator failure and retries the original history detail without replacing the live baseline", async () => {
  const api = createFakeApi(testData);
  const load = vi
    .spyOn(api, "chatHistoryImage")
    .mockRejectedValueOnce(new Error("Original source record changed."))
    .mockResolvedValue(
      chatDetail(JSON.stringify({ mimeType: "image/png", data: "aGVsbG8=" }), { kind: "image" }),
    );
  const live = vi.spyOn(api, "chatDetail");
  const history = vi.spyOn(api, "chatHistory");
  const row: ChatEntry = {
    id: "source/record/image",
    kind: "image",
    title: "原始截图",
    text: "",
    status: "",
    detail_bytes: 64,
    unavailable_bytes: 0,
    paths: [],
    at: null,
    image: { sender: "user" },
  };
  const scope = { agent: "claude-code", sessionId: "session", runtimeId: "connected" };
  render(
    <LocaleProvider systemLanguage="zh">
      <ApiProvider api={api}>
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
          <MessageImage
            entry={row}
            files={scope}
            loadDetail={(id) => readConversationDetail(api, scope, id)}
          />
        </QueryClientProvider>
      </ApiProvider>
    </LocaleProvider>,
  );
  // No stand-in reason in parentheses: the record's own words are behind 「详情」.
  expect(await screen.findByText("图片读取失败")).toBeTruthy();
  expectTechnicalDetails("Original source record changed.");
  expect(screen.getByText("原始记录已变化时，关闭连接后重新连接以刷新历史。")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "重新读取" }));
  await screen.findByRole("button", { name: "查看原图：原始截图" });
  await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
  expect(load.mock.calls).toEqual([
    ["claude-code", "session", row.id, undefined],
    ["claude-code", "session", row.id, undefined],
  ]);
  expect(live).not.toHaveBeenCalled();
  expect(history).not.toHaveBeenCalled();
});
