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

it("keeps a retained command readable and copyable after the archive strips its output", async () => {
  const api = createFakeApi(testData);
  const copy = vi.spyOn(api, "chatCopy");
  const load = vi.fn<(id: string) => Promise<string>>(async () => "output must stay unavailable");
  const command = "npm test -- --runInBand";
  const row: ChatEntry = {
    id: "archived-tool",
    kind: "tool",
    title: "Run tests",
    text: "",
    status: "completed",
    detail_bytes: 0,
    unavailable_bytes: 2048,
    paths: [],
    at: null,
    tool: { kind: "execute", name: "Bash", command },
  };
  renderWithProviders(
    <Transcript
      entries={[row]}
      agent="claude-code"
      mode="all"
      ongoing={false}
      loadDetail={detailReader(load)}
      files={{ agent: "claude-code", sessionId: "archived", runtimeId: null }}
    />,
    { api },
  );
  fireEvent.click(screen.getByText("原始调用"));
  expect(screen.getByText(/原始内容已不可用/)).toBeTruthy();
  expect(screen.getByText("运行命令 · " + command)).toBeTruthy();
  expect(screen.getByText(command, { exact: false, selector: "pre" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "复制调用（脱敏）" }));
  await waitFor(() => expect(copy).toHaveBeenCalledWith(`Bash\n\nRun tests\n\n${command}`));
  expect(load).not.toHaveBeenCalled();
  expect(screen.queryByText("output must stay unavailable")).toBeNull();
});
