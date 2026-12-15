import { detailReader } from "./support/chatDetail";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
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

const entry = (id: string, fields: Partial<ChatEntry>): ChatEntry => ({
  id,
  kind: "tool",
  title: "",
  text: "",
  status: "completed",
  detail_bytes: 0,
  unavailable_bytes: 0,
  paths: [],
  at: null,
  ...fields,
});

it("keeps multiple image results together inside one tool without adding message rows", async () => {
  const tool = entry("tool", { tool: { kind: "read", target: "/work/screens.png" } });
  const images = ["one", "two"].map((id) =>
    entry(id, {
      kind: "image",
      image: { sender: "assistant", tool_id: tool.id },
      detail_bytes: 128,
    }),
  );
  const load = vi.fn<(id: string) => Promise<string>>(async () =>
    JSON.stringify({ mimeType: "image/png", data: "aGVsbG8=" }),
  );
  renderWithProviders(
    <Transcript
      entries={[tool, ...images]}
      agent="codex"
      mode="all"
      ongoing={false}
      loadDetail={detailReader(load, { kind: "image" })}
      files={{ agent: "codex", sessionId: "images", runtimeId: null }}
    />,
    { api: createFakeApi(testData) },
  );
  expect(screen.queryByRole("article")).toBeNull();
  expect(load).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("读取文件 · screens.png", { exact: true }));
  await waitFor(() => {
    expect(screen.getAllByRole("button", { name: "查看原图：读取文件 · screens.png" })).toHaveLength(2);
  });
  expect(screen.queryByRole("button", { name: "复制（脱敏）" })).toBeNull();
  expect(load.mock.calls.map(([id]) => id)).toEqual(["one", "two"]);
});

it.each([
  ["all", null],
  ["compact", null],
  ["all", "runtime"],
  ["compact", "runtime"],
] as const)(
  "loads tool images only after expanding their call in %s history (runtime: %s)",
  async (mode, runtimeId) => {
    const tools = ["a", "b"].map((name) =>
      entry(`source/tool-${name}`, {
        tool: { kind: "read", name: "Read", target: `/work/${name}.png` },
      }),
    );
    const images = ["b", "a"].map((name) =>
      entry(`source/image-${name}`, {
        kind: "image",
        image: { sender: "assistant", tool_id: `source/tool-${name}` },
        detail_bytes: 128,
      }),
    );
    const load = vi.fn<(id: string) => Promise<string>>(async () =>
      JSON.stringify({ mimeType: "image/png", data: "aGVsbG8=" }),
    );
    const entries = [entry("prompt", { kind: "user", text: "看这两张图" }), ...tools, ...images];
    const view = (selectedMode: "all" | "compact" | "mine") => (
      <Transcript
        entries={entries}
        agent="codex"
        mode={selectedMode}
        ongoing={false}
        loadDetail={detailReader(load, { kind: "image" })}
        files={{ agent: "codex", sessionId: "images", runtimeId }}
      />
    );
    const api = createFakeApi(testData);
    api.chatHistoryImage = detailReader((_agent: string, _session: string, id: string) => load(id), {
      kind: "image",
    });
    const rendered = renderWithProviders(view(mode), { api });
    expect(screen.queryByRole("button", { name: /^查看原图：/ })).toBeNull();
    expect(load).not.toHaveBeenCalled();
    if (mode === "compact") {
      fireEvent.click(screen.getByText("工作过程", { exact: true }));
    }
    for (const name of ["a", "b"]) {
      const summary = await screen.findByText(`读取文件 · ${name}.png`, { exact: true });
      const call = summary.closest("details")!;
      fireEvent.click(summary);
      const thumbnail = await screen.findByRole("button", { name: `查看原图：读取文件 · ${name}.png` });
      expect(within(call).getByRole("button", { name: `查看原图：读取文件 · ${name}.png` })).toBe(thumbnail);
      fireEvent.click(summary);
      await waitFor(() => expect(screen.queryByRole("button", { name: /^查看原图：/ })).toBeNull());
    }
    expect(load.mock.calls.map(([id]) => id)).toEqual(["source/image-a", "source/image-b"]);
    rendered.rerender(view("mine"));
    expect(screen.queryByRole("button", { name: /^查看原图：/ })).toBeNull();
  },
);
