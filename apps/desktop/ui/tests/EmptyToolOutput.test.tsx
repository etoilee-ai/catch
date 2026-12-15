import { detailReader } from "./support/chatDetail";
import { cleanup, screen } from "@testing-library/react";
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

it("leaves no blank output block under the exit status of a command that printed nothing", () => {
  const row: ChatEntry = {
    id: "silent-failure",
    kind: "tool",
    title: "Run",
    text: "",
    status: "failed",
    detail_bytes: 0,
    unavailable_bytes: 0,
    terminal: { output_utf16: 0, exit_code: 1 },
    paths: [],
    at: null,
    tool: { kind: "execute", name: "Bash", command: "false" },
  };
  const { container } = renderWithProviders(
    <Transcript
      entries={[row]}
      agent="codex"
      mode="all"
      ongoing={false}
      loadDetail={detailReader(async () => "")}
      files={{ agent: "codex", sessionId: "silent", runtimeId: null }}
    />,
    { api: createFakeApi(testData) },
  );
  expect(screen.getByText("退出码 1", { exact: true })).toBeTruthy();
  expect(container.querySelector(".message-text > pre")).toBeNull();
});
