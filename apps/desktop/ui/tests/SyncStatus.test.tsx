import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { syncedWithErrors, testData } from "./fixture";
import { renderApp } from "./renderApp";
import { createFakeApi, type FakeData } from "./support/fakeApi";
import { expectTechnicalDetails } from "./support/technicalDetails";

afterEach(cleanup);

describe("sync status", () => {
  it("says why new content arrives late while the agents' files cannot be watched", async () => {
    const detail = "too many open files (os error 24)";
    renderApp({ ...testData, watchProblem: { code: "start", detail } });
    expect(await screen.findByText(/已同步/)).toBeTruthy();
    expect(
      await screen.findByText(
        "实时更新已暂停：新内容改由定时检查读入，会晚一些出现；Catch 会在每次检查时重试。",
      ),
    ).toBeTruthy();
    // The engine's words are kept for whoever needs them, out of the sentence the user reads.
    expectTechnicalDetails(detail);
  });

  it("says only the directories it cannot watch wait, and names them behind 「详情」", async () => {
    const detail = "too many open files (os error 24)";
    renderApp({ ...testData, watchProblem: { code: "path", path: "/test/sessions", detail } });
    expect(await screen.findByText(/^部分目录的实时更新已暂停/)).toBeTruthy();
    expectTechnicalDetails(`/test/sessions\n${detail}`);
  });

  it("says which step sync is stuck on, for how long, what to do and that changes wait", async () => {
    const data: FakeData = {
      ...testData,
      syncStall: { stage: "read", agent: "codex", minutes: 3, edits_waiting: true },
    };
    renderApp(data, "zh", createFakeApi(data));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe(
      "同步卡在“读取 Codex 的会话文件”这一步，已经 3 分钟。请确认会话和项目所在的磁盘或文件夹能打开；" +
        "一直没有进展就退出 Catch 再重新打开。你的修改会在这一步结束后保存。",
    );
    // Pages keep showing what was read.
    expect(await screen.findByRole("heading", { name: "全部项目" })).toBeTruthy();
  });

  it("says which agent has records it could not read and sends the user to them", async () => {
    const sync = syncedWithErrors("/Users/dev/.codex/sessions/2026/11", "Permission denied (os error 13)");
    renderApp({
      ...testData,
      sync: { ...sync, unread: { ...sync.unread, agent: "codex", agents: ["codex"] } },
    });
    const alert = await screen.findByRole("alert");
    // The path and the system's words are in settings, beside each file.
    expect(alert.textContent).toBe("Codex 有 1 处读不了，已读到的会话照常显示。");
    expect(await screen.findByRole("heading", { name: "全部项目" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "查看" }));
    expect(await screen.findByRole("heading", { name: "来源与项目" })).toBeTruthy();
    expect(screen.getByRole("region", { name: "Codex · 1 个记录读不了" })).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("names every agent the sync could not read beside the count of all their places", async () => {
    const sync = syncedWithErrors("/Users/dev/.claude/projects", "Permission denied", 3);
    const unread = { ...sync.unread, agents: ["claude-code", "codex"] };
    renderApp({ ...testData, sync: { ...sync, unread } });
    expect(await screen.findByText("Claude Code、Codex 有 3 处读不了，已读到的会话照常显示。")).toBeTruthy();
  });

  it("takes the agents from the same sync as the count, not from sources read at another time", async () => {
    // testData's sources still list a Codex file the latest sync no longer failed on.
    expect(testData.sources.find((source) => source.agent === "codex")?.unreadable).not.toHaveLength(0);
    renderApp({ ...testData, sync: syncedWithErrors("/Users/dev/.claude/projects", "Permission denied") });
    expect(await screen.findByText("Claude Code 有 1 处读不了，已读到的会话照常显示。")).toBeTruthy();
  });
});
