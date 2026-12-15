import { cleanup, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { Transcript } from "../src/features/projects/conversation/Transcript";
import { testData } from "./fixture";
import { createFakeApi } from "./support/fakeApi";
import { renderWithProviders } from "./support/renderWithProviders";
import { chatDetail } from "./support/chatDetail";

vi.mock(
  "../src/features/projects/conversation/useTranscriptVirtualizer",
  () => import("./support/virtualizer"),
);

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it.each(["all", "compact"] as const)(
  "dates recorded user and agent messages in %s mode without inventing a missing time",
  (mode) => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 9, 12));
    const entry = { title: "", status: "completed", detail_bytes: 0, unavailable_bytes: 0, paths: [] };
    const { container } = renderWithProviders(
      <Transcript
        entries={[
          {
            ...entry,
            id: "user",
            kind: "user",
            text: "昨天的问题",
            at: new Date(2026, 11, 8, 9, 40).getTime(),
          },
          {
            ...entry,
            id: "agent",
            kind: "assistant",
            text: "昨天的回答",
            at: new Date(2026, 11, 8, 9, 41).getTime(),
          },
          { ...entry, id: "unknown", kind: "user", text: "没有时间", at: null },
        ]}
        agent="codex"
        mode={mode}
        ongoing={false}
        loadDetail={async () => chatDetail("")}
        files={{ agent: "codex", sessionId: "s1", runtimeId: null }}
      />,
      { api: createFakeApi(testData) },
    );
    expect(screen.getByText("09:40")).toBeTruthy();
    expect(screen.getByText("09:41")).toBeTruthy();
    expect(screen.getByText("没有时间").closest("article")?.querySelector("time")).toBeNull();
    expect(screen.getByText("时间未知")).toBeTruthy();
    expect(screen.getByText("昨天 · 12 月 8 日 · 周二")).toBeTruthy();
    expect(container.querySelector<HTMLTimeElement>(".message-time")?.dateTime).toBe(
      new Date(2026, 11, 8, 9, 40).toISOString(),
    );
  },
);
