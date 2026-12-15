import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AgentActivity, ProjectActivity } from "../src/api";
import { RANGES, spansOf, type Range } from "../src/features/home/spans";
import { failedSync, syncWrote, testData } from "./fixture";
import { rail, renderApp } from "./renderApp";
import { createFakeApi, type FakeData } from "./support/fakeApi";
import { expectTechnicalDetails } from "./support/technicalDetails";

// A Tuesday afternoon, so today, yesterday and the last weeks are fixed whenever the tests run.
const NOW = new Date(2026, 10, 17, 15, 0);
const at = (daysAgo: number, hour: number, minute = 0) =>
  new Date(2026, 10, 17 - daysAgo, hour, minute).getTime();

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.useRealTimers();
});

const STOREFRONT = "/Users/dev/work/storefront";
const BILLING = "/Users/dev/work/billing";

/** Counts for `length` spans, oldest first, zero but the last ones: `endingWith(14, 1, 0)` is yesterday. */
const endingWith = (length: number, ...last: number[]) => [
  ...Array<number>(length - last.length).fill(0),
  ...last,
];

/** One project's activity as the engine counts it, per agent: `[by_span, conversations, in_spans]`. */
function activity(project_id: string, agents: Record<string, [number[], number, number]>): ProjectActivity {
  return {
    project_id,
    agents: Object.entries(agents).map(([agent, [by_span, conversations, in_spans]]): AgentActivity => ({
      agent,
      by_span,
      conversations,
      in_spans,
    })),
  };
}

/**
 * The engine's answer to each of the chart's ranges, told apart by the spans the page asks for; a
 * range the test does not state has no activity.
 */
function byRange(answers: Partial<Record<Range, ProjectActivity[]>>) {
  return (starts: number[]): ProjectActivity[] => {
    const range = RANGES.find((each) => spansOf(each, NOW).starts[0] === starts[0]);
    return (range === undefined ? undefined : answers[range]) ?? [];
  };
}

// What the engine counts for `data()`: storefront's two conversations today, billing's two days
// ago (s3) and a month ago (s5), the unclassified one yesterday.
const DAYS = [
  activity(STOREFRONT, { "claude-code": [endingWith(14, 1), 1, 1], codex: [endingWith(14, 1), 1, 1] }),
  activity(BILLING, { "claude-code": [endingWith(14, 1, 0, 0), 2, 1] }),
  activity("", { "claude-code": [endingWith(14, 1, 0), 1, 1] }),
];
const WEEKS = [
  activity(STOREFRONT, { "claude-code": [endingWith(12, 1), 1, 1], codex: [endingWith(12, 1), 1, 1] }),
  activity(BILLING, { "claude-code": [endingWith(12, 1, 0, 0, 0, 1, 0), 2, 2] }),
  activity("", { "claude-code": [endingWith(12, 1), 1, 1] }),
];
const MONTHS = [
  activity(STOREFRONT, { "claude-code": [endingWith(12, 1), 1, 1], codex: [endingWith(12, 1), 1, 1] }),
  activity(BILLING, { "claude-code": [endingWith(12, 1, 1), 2, 2] }),
  activity("", { "claude-code": [endingWith(12, 1), 1, 1] }),
];

/**
 * The development data at fixed times: storefront talked twice today, the rest earlier, with what
 * the engine answers about them: each project's last activity, billing's purpose taken from its
 * first words, and the activity of each range.
 */
function data(): FakeData {
  const times: Record<string, [number, number]> = {
    s1: [at(0, 14), at(0, 14, 30)],
    s2: [at(0, 10), at(0, 11)],
    s3: [at(2, 9), at(2, 10)],
    s4: [at(1, 19), at(1, 19, 30)],
  };
  const sessions = testData.sessions.map((session) => {
    const [started, updated] = times[session.session_id] ?? [0, 0];
    return { ...session, started_at: started, updated_at: updated };
  });
  // A billing conversation from a month ago counts by week and month but not in the last 14 days.
  const [billing] = testData.sessions.filter((session) => session.session_id === "s3");
  if (billing === undefined) throw new Error("the development data has a billing conversation");
  sessions.push({ ...billing, session_id: "s5", started_at: at(30, 9), updated_at: at(30, 10) });
  const written: Record<string, number> = { s1: at(0, 14, 20), s2: at(0, 11), s3: at(3, 9) };
  return {
    ...testData,
    overviews: {
      ...testData.overviews,
      [BILLING]: { purpose: { text: "把发票导出改成按月分组", source: "first_prompt" } },
    },
    projectActivity: byRange({ day: DAYS, week: WEEKS, month: MONTHS }),
    projects: testData.projects.map((project) => ({
      ...project,
      last_activity: Math.max(
        ...sessions.filter((s) => s.project_id === project.id).map((s) => s.updated_at ?? 0),
      ),
    })),
    sessions,
    artifacts: (testData.artifacts ?? []).map((artifact) => ({
      ...artifact,
      written_at: written[artifact.session_id] ?? null,
    })),
  };
}

/** The home table's rows; the rail lists the projects too, under the same name. */
function rows() {
  const table = within(screen.getByRole("main")).getByRole("list", { name: "项目" });
  return within(table).getAllByRole("button");
}

describe("home page", () => {
  it("opens with today's conversations and every project's activity, unclassified last", async () => {
    const shown = data();
    const api = createFakeApi(shown);
    renderApp(shown, "zh", api, "home");
    expect(within(rail()).getByRole("button", { name: "首页" }).getAttribute("aria-current")).toBe("true");
    expect(await screen.findByText("周二 · 11 月 17 日")).toBeTruthy();
    expect(await screen.findByRole("heading", { name: "今天在 1 个项目里有 2 个对话" })).toBeTruthy();
    await waitFor(() =>
      expect(rows().map((row) => row.querySelector(".home-name")?.textContent)).toEqual([
        "storefront",
        "billing",
        "未归类",
      ]),
    );
    const [storefront, billing, unclassified] = rows();
    // 对话 and 资料 count the last 14 days; 最近一次 is the project's last activity.
    await waitFor(() => expect(storefront?.textContent).toContain("对话2资料2最近一次30 分钟前"));
    // What a project is for: its README's first paragraph, else the first thing said there.
    expect(storefront?.textContent).toContain("网店前端：商品页、购物车和结算。");
    await waitFor(() => expect(billing?.textContent).toContain("把发票导出改成按月分组"));
    expect(billing?.textContent).toContain("对话1资料1");
    expect(unclassified?.textContent).toContain("对话1资料0最近一次昨天 19:30");
    expect(
      within(storefront!).getByRole("img", { name: "近 14 天：Claude Code 1 个对话，Codex 1 个对话" }),
    ).toBeTruthy();
    expect(screen.getByText("近 14 天 · 4 个对话 · 3 份资料")).toBeTruthy();
    // Today's count and the chart both ask for the last 14 days, from local midnight.
    const days = spansOf("day", NOW);
    expect(api.callsOf("projectActivity")).toContainEqual([days.starts, days.end]);
    expect(days.starts.at(-1)).toBe(at(0, 0));

    fireEvent.click(storefront!);
    expect(await screen.findByRole("heading", { name: "storefront" })).toBeTruthy();
  });

  it("counts by week or month when asked, and says what a hovered column holds", async () => {
    const shown = data();
    const api = createFakeApi(shown);
    renderApp(shown, "zh", api, "home");
    await waitFor(() => expect(rows()[1]?.textContent).toContain("对话1"));
    fireEvent.click(screen.getByRole("radio", { name: "近 12 周" }));
    expect(await screen.findByText(/^近 12 周 · 5 个对话 · /)).toBeTruthy();
    await waitFor(() => expect(rows()[1]?.textContent).toContain("对话2"));
    // Twelve weeks from Monday, the last one this week.
    const weeks = spansOf("week", NOW);
    expect(api.callsOf("projectActivity")).toContainEqual([weeks.starts, weeks.end]);
    expect(weeks.starts.at(-1)).toBe(at(1, 0));

    fireEvent.click(screen.getByRole("radio", { name: "近 14 天" }));
    const storefront = rows()[0]!;
    await waitFor(() => expect(storefront.querySelectorAll(".activity-column")).toHaveLength(14));
    fireEvent.mouseEnter(storefront.querySelectorAll(".activity-column")[13]!);
    const card = storefront.querySelector(".activity-card") as HTMLElement;
    expect(within(card).getByText("今天 · 11 月 17 日")).toBeTruthy();
    expect(card.textContent).toContain("Claude Code1 个对话");
    expect(card.textContent).toContain("Codex1 个对话");
    fireEvent.mouseEnter(storefront.querySelectorAll(".activity-column")[12]!);
    expect(within(card).getByText("11 月 16 日 · 周一")).toBeTruthy();
    expect(within(card).getAllByText("没有")).toHaveLength(2);
  });

  it("opens with the range chosen last time, and with days when none or an unknown one is stored", async () => {
    const shown = data();
    renderApp(shown, "zh", createFakeApi(shown), "home");
    expect((await screen.findByRole("radio", { name: "近 14 天" })).getAttribute("aria-checked")).toBe(
      "true",
    );
    fireEvent.click(screen.getByRole("radio", { name: "近 12 个月" }));

    cleanup();
    renderApp(shown, "zh", createFakeApi(shown), "home");
    expect((await screen.findByRole("radio", { name: "近 12 个月" })).getAttribute("aria-checked")).toBe(
      "true",
    );
    expect(await screen.findByText(/^近 12 个月 · /)).toBeTruthy();

    cleanup();
    localStorage.setItem("catch.home-range", "year");
    renderApp(shown, "zh", createFakeApi(shown), "home");
    expect((await screen.findByRole("radio", { name: "近 14 天" })).getAttribute("aria-checked")).toBe(
      "true",
    );
  });

  it("scales weekly activity independently of how many projects share a name", async () => {
    const shown = data();
    const [project] = shown.projects;
    const [session] = shown.sessions;
    const others = Array.from({ length: 3 }, (_, index) => ({
      ...project!,
      id: `${shown.home}/examples/client-${index}/work`,
      name: "work",
    }));
    shown.projects = [project!, ...others];
    // Storefront had one conversation a week ago and three this week; each other project one this week.
    shown.projectActivity = byRange({
      week: [
        activity(project!.id, { "claude-code": [endingWith(12, 1, 3), 4, 4] }),
        ...others.map((other) => activity(other.id, { "claude-code": [endingWith(12, 1), 1, 1] })),
      ],
    });
    shown.sessions = [
      ...[7, 0, 0, 0].map((day, index) => ({
        ...session!,
        session_id: `storefront-${index}`,
        started_at: at(day, 13),
        updated_at: at(day, 14),
      })),
      ...others.map((other, index) => ({
        ...session!,
        session_id: `client-${index}`,
        project_id: other.id,
        cwd: other.id,
      })),
    ];
    renderApp(shown, "zh", createFakeApi(shown), "home");
    fireEvent.click(await screen.findByRole("radio", { name: "近 12 周" }));
    const [storefront, ...clients] = rows();
    const heights = (row: HTMLElement) =>
      Array.from(row.querySelectorAll<HTMLElement>(".activity-cell[data-lit]"), (cell) => cell.style.height);
    await waitFor(() => expect(heights(storefront!)).toEqual(["4px", "11px"]));
    expect(clients).toHaveLength(3);
    for (const client of clients) {
      expect(heights(client)).toEqual(["4px"]);
      expect(client.textContent).toContain("对话1");
    }
  });

  it("keeps each project's purpose while the projects reorder or a new one arrives", async () => {
    const shown = data();
    const api = createFakeApi(shown);
    // Only the first read answers, so a purpose shown later is one the page kept.
    const purposes = api.projectPurposes;
    let reads = 0;
    api.projectPurposes = (ids) => (++reads === 1 ? purposes(ids) : new Promise(() => {}));
    renderApp(shown, "zh", api, "home");
    await waitFor(() => expect(rows()[1]?.textContent).toContain("把发票导出改成按月分组"));

    // A sync finds billing active again; the engine now lists it first.
    const [storefront, billing, unclassified] = shown.projects;
    shown.projects = [{ ...billing!, last_activity: at(0, 14, 50) }, storefront!, unclassified!];
    act(() => api.announce(syncWrote));
    await waitFor(() => expect(rows()[0]?.textContent).toContain("billing"));
    expect(rows()[0]?.textContent).toContain("把发票导出改成按月分组");
    expect(rows()[1]?.textContent).toContain("网店前端：商品页、购物车和结算。");

    // A new project arrives between billing and storefront.
    const docs = { ...shown.projects[0]!, id: "/Users/dev/work/docs", name: "docs" };
    shown.projects = [shown.projects[0]!, docs, ...shown.projects.slice(1)];
    act(() => api.announce(syncWrote));
    await waitFor(() => expect(rows()).toHaveLength(4));
    expect(rows()[0]?.textContent).toContain("把发票导出改成按月分组");
    expect(rows()[2]?.textContent).toContain("网店前端：商品页、购物车和结算。");
  });

  it("counts a conversation active on several days once", async () => {
    const shown = data();
    // Started two days ago and still going yesterday: the engine counts it in both days' spans and
    // once in the range.
    shown.projectActivity = byRange({
      day: [activity(BILLING, { "claude-code": [endingWith(14, 1, 1, 0), 2, 1] }), ...DAYS.slice(0, 1)],
    });
    renderApp(shown, "zh", createFakeApi(shown), "home");
    await waitFor(() => expect(rows()[1]?.textContent).toContain("对话1资料1"));
    expect(
      within(rows()[1]!).getByRole("img", { name: "近 14 天：Claude Code 1 个对话，Codex 0 个对话" }),
    ).toBeTruthy();
    expect(rows()[1]!.querySelectorAll('.activity-cell[data-lit][data-agent="claude-code"]')).toHaveLength(2);
  });

  it("says when today has no conversation yet and when the last one was", async () => {
    const yesterday = data();
    // Storefront's conversations are gone, so the engine lists the other two projects.
    yesterday.projects = yesterday.projects.filter((project) => project.id !== STOREFRONT);
    yesterday.projectActivity = byRange({ day: DAYS.slice(1) });
    renderApp(yesterday, "zh", createFakeApi(yesterday), "home");
    expect(await screen.findByRole("heading", { name: "今天还没有对话" })).toBeTruthy();
    expect(screen.getByText("上次停在昨天 19:30")).toBeTruthy();
    // The projects are still there to open.
    await waitFor(() => expect(rows()).toHaveLength(2));
  });

  it("says nothing of today while a sync still reads and nothing today was found yet", async () => {
    const reading = data();
    reading.projects = reading.projects.filter((project) => project.id !== STOREFRONT);
    reading.projectActivity = byRange({ day: DAYS.slice(1) });
    reading.sync = { state: "reindexing", done: 37, total: 3597 };
    const api = createFakeApi(reading);
    renderApp(reading, "zh", api, "home");
    await waitFor(() => expect(rows()).toHaveLength(2));
    // What the sync has not read yet may hold today's conversations, so the headline waits.
    const title = screen.getByRole("heading", { level: 1 });
    await waitFor(() => expect(api.callsOf("syncState").length).toBeGreaterThan(0));
    expect(title.getAttribute("aria-busy")).toBe("true");
    expect(screen.queryByText("今天还没有对话")).toBeNull();
    expect(screen.queryByText(/上次停在/)).toBeNull();

    reading.sync = { state: "synced", at: at(0, 14, 55) };
    act(() => api.announce(syncWrote));
    expect(await screen.findByRole("heading", { name: "今天还没有对话" })).toBeTruthy();
    expect(screen.getByText("上次停在昨天 19:30")).toBeTruthy();
  });

  it("says none today only once the activity a finished sync wrote is read", async () => {
    const reading = { ...data(), sync: { state: "reindexing", done: 37, total: 3597 } as const };
    const during = byRange({ day: DAYS.slice(1) });
    const after = byRange({ day: DAYS });
    let finished = false;
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    reading.projectActivity = async (starts) => {
      if (!finished) return during(starts);
      await held;
      return after(starts);
    };
    const api = createFakeApi(reading);
    renderApp(reading, "zh", api, "home");
    await waitFor(() => expect(rows()).toHaveLength(3));
    expect(screen.getByText("整理中 37/3597")).toBeTruthy();

    // The sync's end and what it wrote are announced together; its state answers first.
    finished = true;
    Object.assign(reading, { sync: { state: "synced", at: at(0, 14, 55) } });
    act(() => api.announce(syncWrote));
    await waitFor(() => expect(screen.queryByText("整理中 37/3597")).toBeNull());
    expect(screen.queryByText("今天还没有对话")).toBeNull();
    expect(screen.getByRole("heading", { level: 1 }).getAttribute("aria-busy")).toBe("true");

    release();
    expect(await screen.findByRole("heading", { name: "今天在 1 个项目里有 2 个对话" })).toBeTruthy();
  });

  /** No conversation today, then a sync that failed with `sync`; the page opened on home. */
  async function noneTodayAfter(sync: FakeData["sync"]) {
    const failed = data();
    failed.projects = failed.projects.filter((project) => project.id !== STOREFRONT);
    failed.projectActivity = byRange({ day: DAYS.slice(1) });
    failed.sync = sync;
    const api = createFakeApi(failed);
    renderApp(failed, "zh", api, "home");
    expect(await screen.findByRole("heading", { name: "今天还没有对话" })).toBeTruthy();
    return { api, why: screen.getByRole("button", { name: "同步没有完成，查看原因" }) };
  }

  /** What the icon controls, once it is opened. */
  function opened(why: HTMLElement) {
    fireEvent.click(why);
    expect(why.getAttribute("aria-expanded")).toBe("true");
    return document.getElementById(why.getAttribute("aria-controls")!)!;
  }

  it("says none today after a failed sync, with an icon that opens why", async () => {
    // What the failed sync did not read may hold today's conversations; the failure waits behind the icon.
    const { api, why } = await noneTodayAfter(failedSync("disk I/O error"));
    expect(why.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText("同步没有完成，新内容可能暂未显示。")).toBeNull();
    expect(screen.queryByText("disk I/O error")).toBeNull();

    // The icon stands in for 「详情」: one sentence with its retry, the system's own words under it.
    const panel = opened(why);
    const sentence = within(panel).getByText("同步没有完成，新内容可能暂未显示。");
    expect(within(panel).getByText("disk I/O error").tagName).toBe("PRE");
    expect(sentence.textContent).not.toContain("disk I/O error");
    expect(within(panel).queryByText("暂时无法同步会话")).toBeNull();
    expect(within(panel).queryByRole("button", { name: "详情" })).toBeNull();
    expect(within(panel).getByRole("button", { name: "复制" })).toBeTruthy();
    fireEvent.click(within(panel).getByRole("button", { name: "重试" }));
    await waitFor(() => expect(api.callsOf("retrySync")).toHaveLength(1));
  });

  it("closes the failure again from the icon", async () => {
    const { why } = await noneTodayAfter(failedSync("disk I/O error"));
    opened(why);
    fireEvent.click(why);
    expect(why.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText("disk I/O error")).toBeNull();
  });

  it("points to the instructions under it when a failed sync cannot be retried", async () => {
    const { why } = await noneTodayAfter(failedSync("database disk image is malformed", false));
    const panel = opened(why);
    expect(within(panel).getByText("同步没有完成。请按下面的指引处理后重新打开 Catch。")).toBeTruthy();
    expect(within(panel).getByText("database disk image is malformed").tagName).toBe("PRE");
    expect(within(panel).queryByRole("button", { name: "重试" })).toBeNull();
  });

  it("counts today's conversations after a failed sync, with the icon that opens why", async () => {
    // What the failed sync did not read may hold more of today's conversations than the count.
    const failed = { ...data(), sync: failedSync("disk I/O error") };
    renderApp(failed, "zh", createFakeApi(failed), "home");
    expect(await screen.findByRole("heading", { name: "今天在 1 个项目里有 2 个对话" })).toBeTruthy();
    const panel = opened(screen.getByRole("button", { name: "同步没有完成，查看原因" }));
    expect(within(panel).getByText("同步没有完成，新内容可能暂未显示。")).toBeTruthy();
    expect(within(panel).getByText("disk I/O error").tagName).toBe("PRE");
  });

  it("counts today's conversations a sync still reading has found", async () => {
    const reading = { ...data(), sync: { state: "importing", done: 120, total: 480 } as const };
    renderApp(reading, "zh", createFakeApi(reading), "home");
    expect(await screen.findByRole("heading", { name: "今天在 1 个项目里有 2 个对话" })).toBeTruthy();
  });

  it("copies today's conversations by project and says how many secrets were masked", async () => {
    const clipboard: string[] = [];
    // The engine writes the list and masks the secrets in it.
    const markdown = "## storefront\n\n- 登录页在 Safari 上白屏\n- 给购物车加上数量上限\n";
    const copied: FakeData = { ...data(), clipboard, todayConversations: { markdown, masked: 2 } };
    const api = createFakeApi(copied, { markdownLibrary: async () => "/library" });
    renderApp(copied, "zh", api, "home");
    fireEvent.click(await screen.findByRole("button", { name: "阅读今天的对话" }));
    fireEvent.click(await screen.findByRole("button", { name: "今日会话操作" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "复制今天的对话清单" }));
    expect(await screen.findByText("已打码 2 处，粘贴前请检查")).toBeTruthy();
    // Today starts at local midnight, in the language the page shows.
    expect(api.callsOf("todayConversations")).toEqual([[at(0, 0), "zh"]]);
    expect(clipboard).toEqual([markdown]);
  });

  it("invites the user to their Agents when nothing was found, with where Catch reads", async () => {
    const empty: FakeData = { ...data(), projects: [], sessions: [], projectActivity: [] };
    renderApp(empty, "zh", createFakeApi(empty), "home");
    expect(await screen.findByRole("heading", { name: "还没有找到对话" })).toBeTruthy();
    expect(screen.getByText("Claude Code、Codex 等 Agent 的对话会按项目自动出现在这里")).toBeTruthy();
    fireEvent.click(screen.getByText("查看已检查的位置"));
    expect(await screen.findByRole("list", { name: "Catch 读取的位置" })).toBeTruthy();
  });

  it("says why the activity cannot be read, keeps the projects and reads it again on a retry", async () => {
    const shown = data();
    const answer = byRange({ day: DAYS });
    let fail = true;
    shown.projectActivity = (starts) =>
      fail ? Promise.reject({ kind: "failed", message: "database is locked" }) : answer(starts);
    renderApp(shown, "zh", createFakeApi(shown), "home");
    expect(await screen.findByText("读不到活动。请重试。")).toBeTruthy();
    expectTechnicalDetails("database is locked");
    expect(rows()).toHaveLength(3);
    fail = false;
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    await waitFor(() => expect(rows()[0]?.textContent).toContain("对话2"));
    expect(screen.queryByText("读不到活动。请重试。")).toBeNull();
  });

  it("draws no zero while a range's activity is read, and the counts once it arrives", async () => {
    const shown = data();
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    shown.projectActivity = async () => {
      await held;
      return DAYS;
    };
    renderApp(shown, "zh", createFakeApi(shown), "home");
    expect((await screen.findAllByRole("img", { name: "正在读取活动" })).length).toBeGreaterThan(0);
    expect(screen.queryByRole("img", { name: /0 个对话/ })).toBeNull();
    release();
    await waitFor(() => expect(screen.queryByRole("img", { name: "正在读取活动" })).toBeNull());
    expect(screen.getAllByRole("img", { name: /个对话/ }).length).toBeGreaterThan(0);
  });
});
