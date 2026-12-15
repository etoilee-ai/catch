import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { failedSync, testData } from "./fixture";
import { openSourceSettings, renderApp } from "./renderApp";
import { createFakeApi, type FakeData } from "./support/fakeApi";
import { expectTechnicalDetails } from "./support/technicalDetails";

/** The app on the fake over `data`. */
function render(data: FakeData) {
  renderApp(data, "zh", createFakeApi(data));
}

/** What the shell announces after a sync that wrote something. */
const synced = { sync: true, data: true } as const;

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** Opens the card of the records Codex could not read, where the diagnostics are copied from. */
async function openUnreadable() {
  fireEvent.click(await screen.findByRole("button", { name: "1 个记录读不了 ›" }));
}

async function openDiagnostics() {
  await openUnreadable();
  const card = screen.getByRole("region", { name: "Codex · 1 个记录读不了" });
  fireEvent.click(within(card).getByRole("button", { name: "查看诊断信息" }));
}

describe("settings page", () => {
  it("leaves reads the failed sync explains to the sync's recovery at the top", async () => {
    const sync = failedSync("no such table: idx.prompt_choice_alias");
    const blocked = { kind: "store", reason: sync.reason.reason, retryable: true } as const;
    render({ ...testData, sync, failure: blocked });
    const entry = await screen.findByRole("button", { name: /^读取 2 个 Agent/ });
    const card = within(document.getElementById(entry.getAttribute("aria-describedby")!)!);
    expect(card.queryByText(/读不到各 Agent 的状态/)).toBeNull();
    openSourceSettings();
    expect(await screen.findByText("暂时无法同步会话")).toBeTruthy();
    expect((await screen.findAllByText("同步恢复后显示")).length).toBeGreaterThan(0);
    for (const section of [/读不到来源的状态/, /读不到项目/, /读不到已隐藏的项目/, /读不到排除的目录/]) {
      expect(screen.queryByText(section)).toBeNull();
    }
    expect(screen.getAllByRole("button", { name: "重试" })).toHaveLength(1);
  });

  it.each(["pending", "failed"])("can dismiss diagnostics while the read is %s", async (state) => {
    const diagnostics = () =>
      state === "pending"
        ? new Promise<string>(() => {})
        : Promise.reject({ kind: "failed", message: "disk full" });
    renderApp(testData, "zh", createFakeApi(testData, { diagnostics }));
    openSourceSettings();
    await openDiagnostics();
    if (state === "failed")
      expectTechnicalDetails("disk full", await screen.findByRole("region", { name: "诊断信息" }));
    const region = await screen.findByRole("region", { name: "诊断信息" });
    fireEvent.click(within(region).getByRole("button", { name: "关闭诊断信息" }));
    expect(screen.queryByRole("region", { name: "诊断信息" })).toBeNull();
    expect(screen.getAllByRole("button", { name: "查看诊断信息" }).length).toBeGreaterThan(0);
  });

  it("shows unreadable files alongside sync status without exposing format diagnostics", async () => {
    render(testData);
    openSourceSettings();
    const sources = await screen.findByRole("list", { name: "Agent" });
    expect(await within(sources).findByText("Claude Code")).toBeTruthy();
    // Paths start from the home directory as ~, as the design writes them.
    expect(await within(sources).findByText("~/.claude/projects")).toBeTruthy();
    expect(within(sources).getByText(/^4 个会话 · /)).toBeTruthy();
    expect(within(sources).getByText("1 个会话 · 还没完整读过一次")).toBeTruthy();
    expect(sources.textContent).not.toMatch(/turn_context|permission-mode|格式还不认识/);
    expect(within(sources).queryByRole("button", { name: "查看诊断信息" })).toBeNull();

    await openUnreadable();
    const card = screen.getByRole("region", { name: "Codex · 1 个记录读不了" });
    expect(within(card).getByText("其余 1 个不受影响。")).toBeTruthy();
    expect(within(card).getByText("~/.codex/sessions/2026/11")).toBeTruthy();
    expect(within(card).getByText("无读取权限")).toBeTruthy();
    expectTechnicalDetails("Permission denied (os error 13)", card);
    expect(within(card).getByText("查看授权步骤")).toBeTruthy();
    expect(within(card).getByRole("button", { name: "重试" })).toBeTruthy();
  });

  it.each([true, false])("keeps diagnostics opt-in with unknown formats present: %s", async (unknown) => {
    const sources = testData.sources.map((source) => ({
      ...source,
      unreadable: [],
      unknown_records: unknown ? source.unknown_records : [],
      unknown_metadata: unknown ? source.unknown_metadata : [],
    }));
    const data = { ...testData, sources };
    const diagnostics = vi.fn<() => Promise<string>>().mockResolvedValue("local diagnostic report");
    renderApp(data, "zh", createFakeApi(data, { diagnostics }));
    openSourceSettings();
    const list = await screen.findByRole("list", { name: "Agent" });
    expect(list.textContent).not.toMatch(/turn_context|permission-mode|格式还不认识/);
    expect(diagnostics).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "查看诊断信息" }));
    const region = await screen.findByRole("region", { name: "诊断信息" });
    expect(await within(region).findByText("local diagnostic report")).toBeTruthy();
    expect(diagnostics).toHaveBeenCalledTimes(1);
  });

  it("marks a directory Catch cannot read, with the system's words behind 「详情」", async () => {
    const reason = "Operation not permitted (os error 1)";
    const locations = testData.locations.map((location) =>
      location.agent === "claude-code"
        ? { ...location, status: { kind: "unreadable" as const, reason, permission_denied: false } }
        : location,
    );
    render({ ...testData, locations });
    openSourceSettings();
    const sources = await screen.findByRole("list", { name: "Agent" });
    expect(await within(sources).findByText("~/.claude/projects（读不到）")).toBeTruthy();
    expectTechnicalDetails(`/Users/dev/.claude/projects: ${reason}`, sources);
  });

  it("says why the agents' directories could not be read, and shows them on a retry", async () => {
    const api = createFakeApi(testData);
    vi.spyOn(api, "sourceLocations").mockRejectedValueOnce({ kind: "failed", message: "disk I/O error" });
    renderApp(testData, "zh", api);
    openSourceSettings();
    const problem = await screen.findByText("读不到各 Agent 的会话目录。请重试。");
    fireEvent.click(within(problem.closest("div") ?? document.body).getByRole("button", { name: "重试" }));
    const sources = await screen.findByRole("list", { name: "Agent" });
    expect(await within(sources).findByText("~/.claude/projects")).toBeTruthy();
    expect(screen.queryByText(/读不到各 Agent 的会话目录/)).toBeNull();
  });

  it("says a source is being synced while a sync reads, beside when it was last read in full", async () => {
    render({ ...testData, sync: { state: "starting" } });
    openSourceSettings();
    const list = await screen.findByRole("list", { name: "Agent" });
    expect(await within(list).findByText("4 个会话 · 正在同步（上次：刚刚）")).toBeTruthy();
    expect(within(list).getByText("1 个会话 · 正在同步")).toBeTruthy();
  });

  it("shows when each source was last read in full, as an earlier run or catch sync left it", async () => {
    const earlier = Date.now() - 5 * 60_000;
    const sources = testData.sources.map((source) => ({
      ...source,
      last_synced: null,
      last_complete_sync: earlier,
    }));
    // catch sync holds the store, so no sync of this run has read anything yet.
    render({ ...testData, sources, sync: { state: "waiting_for_writer" } });
    openSourceSettings();
    const list = await screen.findByRole("list", { name: "Agent" });
    expect(await within(list).findByText("4 个会话 · 5 分钟前")).toBeTruthy();
    // Records the latest sync could not read leave the time of the last read that got them all.
    expect(within(list).getByText("1 个会话 · 5 分钟前")).toBeTruthy();
  });

  it("keeps when each source was last read in full true as minutes pass", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const sources = testData.sources.map((source) => ({
        ...source,
        last_synced: null,
        last_complete_sync: Date.now() - 5 * 60_000,
      }));
      render({ ...testData, sources, sync: { state: "waiting_for_writer" } });
      openSourceSettings();
      const list = await screen.findByRole("list", { name: "Agent" });
      expect(await within(list).findByText("4 个会话 · 5 分钟前")).toBeTruthy();
      // Nothing the engine answers changes; the clock alone moves the words.
      await vi.advanceTimersByTimeAsync(5 * 60_000);
      expect(await within(list).findByText("4 个会话 · 10 分钟前")).toBeTruthy();
      cleanup();

      const readNow = sources.map((source) => ({ ...source, last_complete_sync: Date.now() }));
      render({ ...testData, sources: readNow, sync: { state: "starting" } });
      openSourceSettings();
      const syncing = await screen.findByRole("list", { name: "Agent" });
      expect(await within(syncing).findByText("4 个会话 · 正在同步（上次：刚刚）")).toBeTruthy();
      await vi.advanceTimersByTimeAsync(2 * 60_000);
      expect(await within(syncing).findByText("4 个会话 · 正在同步（上次：2 分钟前）")).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows the whole diagnostics text before copying it", async () => {
    const copyText = vi.fn<(text: string) => Promise<void>>(() => Promise.resolve());
    // The shell's diagnostics, as it writes them.
    const text = "claude-code: 14 files, 0 unreadable\ncodex: 1 files, 1 unreadable";
    const data = { ...testData, diagnostics: text };
    renderApp(data, "zh", createFakeApi(data, { copyText }));
    openSourceSettings();
    await openDiagnostics();
    expect(await screen.findByText(text, { collapseWhitespace: false })).toBeTruthy();
    expect(copyText).not.toHaveBeenCalled();

    const region = screen.getByRole("region", { name: "诊断信息" });
    fireEvent.click(within(region).getByRole("button", { name: "复制诊断信息" }));
    await waitFor(() => expect(within(region).getByRole("status").textContent).toBe("已复制"));
    expect(copyText).toHaveBeenCalledWith(text);
  });

  it("keeps diagnostics readable while copying and exposes a failure's details before retry", async () => {
    let fail!: (error: unknown) => void;
    const copyText = vi
      .fn<(text: string) => Promise<void>>()
      .mockImplementationOnce(
        () =>
          new Promise((_, reject) => {
            fail = reject;
          }),
      )
      .mockResolvedValue(undefined);
    const diagnostics = vi.fn<() => Promise<string>>().mockResolvedValue("reviewed diagnostic text");
    renderApp(testData, "zh", createFakeApi(testData, { copyText, diagnostics }));
    openSourceSettings();
    await openDiagnostics();
    const region = await screen.findByRole("region", { name: "诊断信息" });
    const copy = await within(region).findByRole("button", { name: "复制诊断信息" });
    copy.focus();
    fireEvent.click(copy);
    fireEvent.click(copy);
    expect(copyText.mock.calls).toEqual([["reviewed diagnostic text"]]);
    expect(copy.getAttribute("aria-busy")).toBe("true");
    expect(document.activeElement).toBe(copy);
    expect(within(region).getByText("reviewed diagnostic text")).toBeTruthy();
    fail({ kind: "failed", message: "clipboard locked" });
    expect(await within(region).findByRole("alert")).toBeTruthy();
    expectTechnicalDetails("clipboard locked", region);
    fireEvent.click(copy);
    await waitFor(() => expect(within(region).getByRole("status").textContent).toBe("已复制"));
    expect(within(region).queryByRole("alert")).toBeNull();
    expect(copyText.mock.calls).toEqual([["reviewed diagnostic text"], ["reviewed diagnostic text"]]);
    expect(diagnostics).toHaveBeenCalledTimes(1);
  });

  it("keeps the diagnostics the user is reading when new data arrives", async () => {
    const diagnostics = vi.fn<() => Promise<string>>();
    diagnostics.mockResolvedValueOnce("written first").mockResolvedValue("written later");
    const api = createFakeApi(testData, { diagnostics });
    const sourceHealth = vi.spyOn(api, "sourceHealth");
    renderApp(testData, "zh", api);
    openSourceSettings();
    await openDiagnostics();
    expect(await screen.findByText("written first")).toBeTruthy();

    const reads = sourceHealth.mock.calls.length;
    api.announce(synced);
    await waitFor(() => expect(sourceHealth.mock.calls.length).toBeGreaterThan(reads));
    expect(screen.getByText("written first")).toBeTruthy();
    expect(diagnostics).toHaveBeenCalledTimes(1);
  });

  it("writes the diagnostics again when the user retries a failure", async () => {
    const diagnostics = vi.fn<() => Promise<string>>();
    diagnostics.mockRejectedValueOnce({ kind: "failed", message: "disk full" }).mockResolvedValue("written");
    renderApp(testData, "zh", createFakeApi(testData, { diagnostics }));
    openSourceSettings();
    await openDiagnostics();
    expect(await screen.findByText("这次操作未能完成。请重试。")).toBeTruthy();
    expectTechnicalDetails("disk full");

    const region = screen.getByRole("region", { name: "诊断信息" });
    fireEvent.click(within(region).getByRole("button", { name: "重试" }));
    expect(await screen.findByText("written")).toBeTruthy();
  });

  it("keeps the sources last read when a refresh fails, saying why and offering a retry", async () => {
    const api = createFakeApi(testData);
    const sourceHealth = vi.spyOn(api, "sourceHealth");
    renderApp(testData, "zh", api);
    openSourceSettings();
    const sources = await screen.findByRole("list", { name: "Agent" });
    expect(await within(sources).findByText(/^4 个会话 · /)).toBeTruthy();

    sourceHealth.mockRejectedValueOnce({
      kind: "store",
      reason: { code: "system", detail: "database is locked" },
      retryable: true,
    });
    api.announce(synced);
    expect(
      await screen.findByText(
        "来源的状态没能刷新，下面是上次读到的：Catch 读写自己的数据时出错。请重试；如果一直出错，请重新打开 Catch。",
      ),
    ).toBeTruthy();
    expect(within(sources).getByText(/^4 个会话 · /)).toBeTruthy();

    expectTechnicalDetails("database is locked");
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    await waitFor(() =>
      expect(
        screen.queryByText(
          "来源的状态没能刷新，下面是上次读到的：Catch 读写自己的数据时出错。请重试；如果一直出错，请重新打开 Catch。",
        ),
      ).toBeNull(),
    );
  });

  it("says why sources cannot be read and still offers the diagnostics", async () => {
    render({
      ...testData,
      failure: { kind: "failed", message: "database disk image is malformed" },
    });
    openSourceSettings();
    expect(await screen.findByText("读不到来源的状态")).toBeTruthy();
    expect(screen.getByText("读不到项目")).toBeTruthy();
    expect(screen.getByText("读不到排除的目录")).toBeTruthy();
    // Each section that could not read says why.
    expect(screen.getAllByText("这次操作未能完成。请重试。")).toHaveLength(3);
    expect(screen.queryByText("database disk image is malformed")).toBeNull();
    const toggles = screen.getAllByRole("button", { name: "详情" });
    expect(toggles).toHaveLength(3);
    for (const toggle of toggles) fireEvent.click(toggle);
    expect(screen.getAllByText("database disk image is malformed")).toHaveLength(3);
    expect(screen.getByRole("button", { name: "查看诊断信息" })).toBeTruthy();
  });
});
