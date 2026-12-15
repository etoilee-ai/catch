import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Api } from "../src/api";
import { failedSync, testData } from "./fixture";
import { openProject, openSettings, rail, renderApp } from "./renderApp";
import { createFakeApi, type FakeData } from "./support/fakeApi";
import { expectTechnicalDetails } from "./support/technicalDetails";

afterEach(cleanup);

/** The app on the fake over `data`. */
function render(data: FakeData, locale: "zh" | "en" = "zh", start: "projects" | "home" = "projects") {
  renderApp(data, locale, createFakeApi(data), start);
}

/**
 * The fake over `data`, whose shell replaces or repairs the damaged data when asked: the sync is
 * done and the data reads again, which it announces, as the shell does.
 */
function recovering(data: FakeData) {
  const api = createFakeApi(data, {
    recoverFromBackups: async () => {
      data.sync = { state: "synced", at: Date.now() };
      data.failure = undefined;
      api.announce({ sync: true, data: true, edits: true, chats: true });
    },
  });
  return api;
}

describe("app frame", () => {
  it("opens on the home page, marked in the rail, and shows every project and one chosen there", async () => {
    // The engine lists the unclassified conversations first here, as if they were the latest.
    const unclassified = testData.projects.filter((project) => project.id === "");
    const projects = [...unclassified, ...testData.projects.filter((project) => project.id !== "")];
    render({ ...testData, projects }, "zh", "home");
    expect(within(rail()).getByRole("button", { name: "首页" }).getAttribute("aria-current")).toBe("true");
    expect(await screen.findByRole("heading", { level: 1 })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "复制今天的对话清单" })).toBeNull();
    expect(screen.queryByText("浏览器预览 · 示例数据")).toBeNull();
    const list = await within(rail()).findByRole("list", { name: "项目" });
    fireEvent.click(within(list).getByRole("button", { name: "全部项目" }));
    expect(within(list).getByRole("button", { name: "全部项目" }).getAttribute("aria-current")).toBe("true");
    expect(await screen.findByRole("heading", { name: "全部项目" })).toBeTruthy();
    // Unclassified conversations come after every project.
    expect(
      within(list)
        .getAllByRole("button")
        .map((button) => button.textContent),
    ).toEqual(["全部项目", "storefront", "billing", "未归类"]);

    await openProject("billing");
    expect(await screen.findByRole("heading", { name: "billing" })).toBeTruthy();
    expect(within(list).getByRole("button", { name: "billing" }).getAttribute("aria-current")).toBe("true");
  });

  it("dismisses the sample data notice until the browser preview reloads", async () => {
    const api = { ...createFakeApi(testData), samplePreview: true };
    const notice = "Browser preview · Sample data";
    renderApp(testData, "en", api, "home");
    expect(screen.getByText(notice)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Dismiss notice" }));
    expect(screen.queryByText(notice)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "All projects" }));
    expect(await screen.findByRole("heading", { name: "All projects" })).toBeTruthy();
    expect(screen.queryByText(notice)).toBeNull();

    cleanup();
    renderApp(testData, "en", api, "home");
    expect(screen.getByText(notice)).toBeTruthy();
  });

  it("opens General first and goes back to the project settings was opened from", async () => {
    render(testData);
    await openProject("billing");
    openSettings();
    const sections = within(screen.getByRole("navigation", { name: "设置的分类" })).getAllByRole("button");
    expect(sections.map((section) => section.textContent)).toEqual([
      "通用",
      "来源与项目",
      "会话复用",
      "我的数据",
    ]);
    expect(sections[0]?.getAttribute("aria-current")).toBe("true");
    expect(screen.getByRole("heading", { name: "通用" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "来源与项目" }));
    expect(await screen.findByRole("heading", { name: "来源与项目" })).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Markdown 会话库" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "返回" }));
    expect(await screen.findByRole("heading", { name: "billing" })).toBeTruthy();
    openSettings();
    expect(screen.getByRole("heading", { name: "通用" })).toBeTruthy();
  });

  it("lists the Agents Catch reads at the foot of the rail, with how each stands", async () => {
    render(testData);
    const entry = await screen.findByRole("button", { name: /^读取 2 个 Agent/ });
    expect(entry.textContent).toContain("2 个 Agent");
    const card = within(document.getElementById(entry.getAttribute("aria-describedby")!)!);
    expect(card.getByText("读取的 Agent")).toBeTruthy();
    expect(card.getByText("Claude Code")).toBeTruthy();
    expect(card.getByText("已同步")).toBeTruthy();
    expect(card.getByText("Codex")).toBeTruthy();
    expect(card.getByText("1 个记录读不了")).toBeTruthy();
    fireEvent.click(entry);
    expect(await screen.findByRole("heading", { name: "来源与项目" })).toBeTruthy();
  });

  it.each([
    ["home", "首页"],
    ["projects", "全部项目"],
  ] as const)("opens source settings directly from an empty %s page", async (start, pageName) => {
    render({ ...testData, projects: [], sessions: [] }, "zh", start);
    const choose = await screen.findByRole("button", { name: "在设置中选择会话位置" });
    fireEvent.click(choose);
    expect(await screen.findByRole("heading", { name: "来源与项目" })).toBeTruthy();
    expect(await screen.findByRole("button", { name: "更换 Codex 的配置目录" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "返回" }));
    expect(within(rail()).getByRole("button", { name: pageName }).getAttribute("aria-current")).toBe("true");
    expect(await screen.findByRole("button", { name: "在设置中选择会话位置" })).toBeTruthy();
  });

  it("names the Agent entry by how the Agents stand, as its dot shows it", async () => {
    const dot = (entry: HTMLElement) => entry.querySelector(".agent-entry-state")?.getAttribute("data-tone");
    // The development data has a Codex directory Catch could not read: that needs attention first.
    render(testData);
    expect(dot(await screen.findByRole("button", { name: "读取 2 个 Agent，有 1 个需要处理" }))).toBe(
      "warning",
    );
    cleanup();

    const readable = testData.sources.map((source) => ({ ...source, unreadable: [] }));
    render({ ...testData, sources: readable });
    expect(dot(await screen.findByRole("button", { name: "读取 2 个 Agent，都已同步" }))).toBe("ok");
    cleanup();

    // Nothing is read while catch sync holds the store, so there is nothing to judge yet. The entry
    // says what Catch waits for, as it says how far a read has got, and no notice above the page does.
    // Each Agent read in full before, by an earlier run or by catch sync, says when.
    const readBefore = readable.map((source) => ({
      ...source,
      last_synced: null,
      last_complete_sync: source.last_complete_sync === null ? null : Date.now() - 18 * 60_000,
    }));
    render({ ...testData, sources: readBefore, sync: { state: "waiting_for_writer" } });
    const waiting = await screen.findByRole("button", { name: "读取 2 个 Agent，等 catch sync 写完再同步" });
    expect(dot(waiting)).toBeUndefined();
    expect(within(waiting).getByRole("status").textContent).toBe("等 catch sync");
    const waitingCard = within(document.getElementById(waiting.getAttribute("aria-describedby")!)!);
    expect(waitingCard.getByText("catch sync 正在写入，写完后 Catch 接着同步。")).toBeTruthy();
    expect(waitingCard.getByText("18 分钟前")).toBeTruthy();
    expect(waitingCard.getByText("还没同步完")).toBeTruthy();
    expect(screen.queryByText(/结束后继续同步/)).toBeNull();
    cleanup();

    render({ ...testData, sync: { state: "importing", done: 120, total: 480 } });
    const reading = await screen.findByRole("button", { name: "读取 2 个 Agent，读取中 120/480" });
    expect(dot(reading)).toBeUndefined();
    cleanup();

    // After an update the sessions read before are parsed again; the card says what that means.
    render({ ...testData, sync: { state: "reindexing", done: 37, total: 3597 } });
    const reindexing = await screen.findByRole("button", {
      name: "读取 2 个 Agent，重新整理读过的会话 37/3597",
    });
    expect(dot(reindexing)).toBeUndefined();
    expect(within(reindexing).getByRole("status").textContent).toBe("整理中 37/3597");
    const card = within(document.getElementById(reindexing.getAttribute("aria-describedby")!)!);
    expect(card.getByText(/新对话已经先显示/)).toBeTruthy();
  });

  it("keeps when a waiting Agent last synced true as the wait goes on", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const sources = testData.sources.map((source) => ({
        ...source,
        unreadable: [],
        last_synced: null,
        last_complete_sync: Date.now() - 18 * 60_000,
      }));
      render({ ...testData, sources, sync: { state: "waiting_for_writer" } });
      const waiting = await screen.findByRole("button", {
        name: "读取 2 个 Agent，等 catch sync 写完再同步",
      });
      const card = within(document.getElementById(waiting.getAttribute("aria-describedby")!)!);
      expect(card.getAllByText("18 分钟前")).toHaveLength(2);
      // Nothing the engine answers changes while it waits; the clock alone moves the words.
      await vi.advanceTimersByTimeAsync(5 * 60_000);
      expect(card.getAllByText("23 分钟前")).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("says why the Agents' status could not be read, and settings reads it again", async () => {
    const api = createFakeApi(testData);
    vi.spyOn(api, "sourceHealth").mockRejectedValueOnce({ kind: "failed", message: "database is locked" });
    renderApp(testData, "zh", api);
    const entry = await screen.findByRole("button", { name: "读取 2 个 Agent，读不到它们现在的状态" });
    const card = within(document.getElementById(entry.getAttribute("aria-describedby")!)!);
    expect(card.getByText("读不到各 Agent 的状态。请重试。")).toBeTruthy();
    expect(card.getByText("点击到设置里再试一次")).toBeTruthy();

    fireEvent.click(entry);
    const sources = await screen.findByRole("list", { name: "Agent" });
    // Settings read the Agents again, so each row says what Catch holds and when it last read it.
    expect(await within(sources).findByText(/^4 个会话 · /)).toBeTruthy();
  });

  it("keeps sync recovery in source settings while the project is readable", async () => {
    const reason = "no such table: idx.prompt_choice_alias";
    const data: FakeData = {
      ...testData,
      sync: failedSync(reason),
    };
    const api = createFakeApi(data);
    renderApp(data, "zh", api);
    await openProject("billing");
    expect(await screen.findByRole("heading", { name: "billing" })).toBeTruthy();
    const entry = await screen.findByRole("button", { name: "读取 2 个 Agent，上次同步没有完成" });
    expect(within(entry).getByText("同步未完成")).toBeTruthy();
    expect(within(screen.getByRole("main")).queryByText("暂时无法同步会话")).toBeNull();

    fireEvent.click(entry);
    expect(await screen.findByRole("heading", { name: "来源与项目" })).toBeTruthy();
    expect(screen.getByText("暂时无法同步会话")).toBeTruthy();
    expectTechnicalDetails(reason);
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    await waitFor(() => expect(api.callsOf("retrySync")).toHaveLength(1));
  });

  const detail = "Error code 13: database or disk is full";
  const diskFull = { code: "disk_full", detail } as const;
  it.each([
    ["stopped the sync", diskFull, "新内容可能暂未显示。存放 Catch 数据的磁盘已满。请腾出一些空间后重试。"],
    [
      "stopped the index repair",
      { code: "recovery_blocked", cause: diskFull } as const,
      "新内容可能暂未显示。Catch 没能完成索引修复。存放 Catch 数据的磁盘已满。请腾出一些空间后重试。",
    ],
  ])(
    "says to free space when a full disk %s, keeping SQLite's words behind 「详情」",
    async (_, reason, said) => {
      const data: FakeData = {
        ...testData,
        sync: { ...failedSync(detail), reason: { code: "store", reason } },
      };
      const api = createFakeApi(data);
      renderApp(data, "zh", api);
      fireEvent.click(await screen.findByRole("button", { name: "读取 2 个 Agent，上次同步没有完成" }));

      expect(await screen.findByText(said)).toBeTruthy();
      expectTechnicalDetails(detail);
      fireEvent.click(screen.getByRole("button", { name: "重试" }));
      await waitFor(() => expect(api.callsOf("retrySync")).toHaveLength(1));
    },
  );

  it("shows the first import's progress after retrying sync from all projects", async () => {
    const reason = "no such table: idx.prompt_choice_alias";
    const data: FakeData = {
      ...testData,
      sync: failedSync(reason),
      failure: { kind: "store", reason: { code: "system", detail: reason }, retryable: true },
    };
    // The retried sync starts the first import over; until it ends there is no data yet.
    const api = createFakeApi(data, {
      retrySync: async () => {
        data.sync = { state: "importing", done: 120, total: 480 };
        data.failure = { kind: "no_data_yet" };
        api.announce({ sync: true, data: true });
      },
    });
    renderApp(data, "zh", api);

    fireEvent.click(await screen.findByRole("button", { name: "重试" }));
    const progress = await screen.findByRole("progressbar", { name: "导入进度" });
    expect(progress.getAttribute("value")).toBe("120");
    expect(progress.getAttribute("max")).toBe("480");
    expect(await screen.findByRole("list", { name: "Catch 读取的位置" })).toBeTruthy();
  });

  it("offers going back to the newest backup when Catch's own data is damaged and reads again after", async () => {
    const reason = "database /Users/sam/Library/Application Support/Catch/archive.db is damaged or missing";
    const data: FakeData = {
      ...testData,
      sync: {
        state: "failed",
        reason: { code: "store", reason: { code: "system", detail: reason } },
        retryable: false,
        recovery: { restore_at: Date.UTC(2026, 10, 20, 9, 30), dropped: [] },
      },
      failure: { kind: "failed", message: reason },
    };
    const api = recovering(data);
    renderApp(data, "zh", api);

    expect(await screen.findByText("Catch 的数据文件损坏了")).toBeTruthy();
    expect(screen.getByText(/^可以回退到 .+ 的自动备份。/)).toBeTruthy();
    expect(screen.queryByRole("list", { name: "会移除的对话" })).toBeNull();
    expect(screen.queryByRole("button", { name: "重试" })).toBeNull();
    expect(screen.getByText("技术详情").closest("details")!.open).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "回退到备份" }));
    await waitFor(() => expect(api.callsOf("recoverFromBackups")).toHaveLength(1));
    await waitFor(() => expect(screen.queryByText("Catch 的数据文件损坏了")).toBeNull());
  });

  it("offers a repair in place that names the conversations it removes before the user agrees", async () => {
    const reason = "database /Users/sam/Library/Application Support/Catch/archive.db is damaged or missing";
    const data: FakeData = {
      ...testData,
      sync: {
        state: "failed",
        reason: { code: "store", reason: { code: "system", detail: reason } },
        retryable: false,
        recovery: {
          restore_at: null,
          dropped: [
            { agent: "codex", title: "把登录页改好", path: "/Users/sam/.codex/sessions/a.jsonl" },
            { agent: "claude-code", title: null, path: "/Users/sam/.claude/projects/b.jsonl" },
          ],
        },
      },
      failure: { kind: "failed", message: "database disk image is malformed" },
    };
    const api = recovering(data);
    renderApp(data, "zh", api);

    expect(await screen.findByText(/^可以原地修复：/)).toBeTruthy();
    expect(screen.queryByText(/回退到/)).toBeNull();
    expect(screen.getByText(/^有 2 个对话的部分内容在所有备份里也已损坏/)).toBeTruthy();
    const removed = screen.getByRole("list", { name: "会移除的对话" });
    expect(
      within(removed)
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual(["把登录页改好", "/Users/sam/.claude/projects/b.jsonl"]);
    fireEvent.click(screen.getByRole("button", { name: "修复" }));
    await waitFor(() => expect(api.callsOf("recoverFromBackups")).toHaveLength(1));
    await waitFor(() => expect(screen.queryByText("Catch 的数据文件损坏了")).toBeNull());
  });

  // The writer reports the damage that stopped it; a reader of the same store fails in SQLite's
  // words, which differ by the database and the damage.
  it.each([
    ["settings", "file is not a database"],
    ["archive", "database disk image is malformed"],
  ])("offers the recovery on the home page when reading the damaged %s fails", async (file, readError) => {
    const reason = `database /Users/sam/Library/Application Support/Catch/${file}.db is damaged or missing`;
    const data: FakeData = {
      ...testData,
      sync: {
        state: "failed",
        reason: { code: "store", reason: { code: "system", detail: reason } },
        retryable: false,
        recovery: { restore_at: Date.UTC(2026, 10, 20, 9, 30), dropped: [] },
      },
      failure: { kind: "failed", message: readError },
    };
    render(data);

    expect(await screen.findByText("Catch 的数据文件损坏了")).toBeTruthy();
    expect(screen.getByRole("button", { name: "回退到备份" })).toBeTruthy();
    expect(screen.queryByText("读不到项目")).toBeNull();
  });

  it("shows every text in English for an English locale", async () => {
    const storefront = "/Users/dev/work/storefront";
    // As the engine answers the project's overview: when its first conversation started, and how
    // many artifacts it holds.
    render(
      {
        ...testData,
        overviews: {
          [storefront]: {
            ...testData.overviews?.[storefront],
            started_at: Date.UTC(2026, 10, 2, 9),
            artifact_count: 2,
          },
        },
      },
      "en",
    );
    const navigation = screen.getByRole("navigation", { name: "Pages" });
    const projects = await within(navigation).findByRole("list", { name: "Projects" });
    expect(within(projects).getByRole("button", { name: "All projects" })).toBeTruthy();
    expect(within(navigation).getByRole("button", { name: "Artifacts" })).toBeTruthy();
    fireEvent.click(await within(projects).findByRole("button", { name: "storefront" }));
    const sessions = await screen.findByRole("list", { name: "Conversations" });
    expect(within(sessions).getByTitle("4 turns · 30 minutes").textContent).toBe("4 turns · 30 minutes");
    expect(within(sessions).getByText("5 minutes ago")).toBeTruthy();
    expect(
      screen.getByText(/^Started Nov 2(, 2026)? · Claude Code, Codex · 2 conversations · 2 artifacts$/),
    ).toBeTruthy();
    expect(await screen.findByRole("button", { name: /^Reading 2 agents/ })).toBeTruthy();
  });

  it("hands the shell its recovery dialog's words in the UI language, again when it changes", async () => {
    const setRecoveryText = vi.fn<Api["setRecoveryText"]>(async () => {});
    renderApp(testData, "zh", createFakeApi(testData, { setRecoveryText }), "home");
    try {
      await waitFor(() =>
        expect(setRecoveryText).toHaveBeenLastCalledWith(
          expect.objectContaining({
            title: "Catch 的页面接连意外停止",
            reload: "重新加载",
            quit: "退出 Catch",
          }),
        ),
      );
      openSettings();
      fireEvent.change(screen.getByRole("combobox", { name: "界面语言" }), { target: { value: "en" } });
      await waitFor(() =>
        expect(setRecoveryText).toHaveBeenLastCalledWith(
          expect.objectContaining({
            title: "Catch's page stopped unexpectedly several times",
            reload: "Reload",
          }),
        ),
      );
    } finally {
      localStorage.clear();
    }
  });
});
