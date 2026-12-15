import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { syncWrote, testData } from "./fixture";
import { renderApp } from "./renderApp";
import { createFakeApi, type FakeData } from "./support/fakeApi";
import { expectTechnicalDetails } from "./support/technicalDetails";

afterEach(cleanup);

/** Renders every project on the fake over `data`. */
function show(data: FakeData, api = createFakeApi(data)) {
  renderApp(data, "zh", api);
  return api;
}

describe("projects page before there are projects to show", () => {
  it("shows the empty state only after a successful read, with where Catch looked", async () => {
    show({ ...testData, projects: [], sessions: [] });
    expect(await screen.findByRole("heading", { name: "还没有找到对话" })).toBeTruthy();
    expect(
      await screen.findByText(
        "这些位置里还没有对话。在 Claude Code 或 Codex 里开始一次对话，它会自动出现在这里。",
      ),
    ).toBeTruthy();
    const places = screen.getByRole("list", { name: "Catch 读取的位置" });
    expect(within(places).getByText("/Users/dev/.claude/projects")).toBeTruthy();
    expect(within(places).getAllByText("找到了")).toHaveLength(2);
  });

  it("says when no agent keeps sessions on this computer, and what to do", async () => {
    show({
      ...testData,
      projects: [],
      sessions: [],
      locations: testData.locations.map((place) => ({ ...place, status: { kind: "missing" } })),
    });
    expect(
      await screen.findByText(
        "这台电脑上还没有 Claude Code 或 Codex 的会话记录。装好其中一个并开始一次对话，它会自动出现在这里，不用重新打开 Catch。",
      ),
    ).toBeTruthy();
    const places = screen.getByRole("list", { name: "Catch 读取的位置" });
    expect(within(places).getAllByText("这台电脑上没有")).toHaveLength(2);
    expect(within(places).queryByText("找到了")).toBeNull();
  });

  it("shows why a place cannot be read instead of calling it missing, and checks again", async () => {
    const data: FakeData = {
      ...testData,
      projects: [],
      sessions: [],
      locations: [
        {
          agent: "claude-code",
          path: "/Users/dev/.claude/projects",
          status: { kind: "unreadable", reason: "Permission denied (os error 13)", permission_denied: true },
        },
        { agent: "codex", path: "/Users/dev/.codex/sessions", status: { kind: "missing" } },
      ],
    };
    show(data);
    const places = await screen.findByRole("list", { name: "Catch 读取的位置" });
    expect(within(places).getByText("无读取权限")).toBeTruthy();
    expectTechnicalDetails("Permission denied (os error 13)", places);
    expect(within(places).getAllByText("这台电脑上没有")).toHaveLength(1);
    expect(
      screen.getByText("有的位置 Catch 读不到，点它旁边的「详情」可以看原因。处理好之后点「重新检查」。"),
    ).toBeTruthy();
    expect(screen.queryByText(/这台电脑上还没有/)).toBeNull();

    data.locations = data.locations.map((place) => ({ ...place, status: { kind: "found" } }));
    fireEvent.click(screen.getByRole("button", { name: "重新检查" }));
    expect(await within(places).findAllByText("找到了")).toHaveLength(2);
    expect(screen.queryByRole("button", { name: "重新检查" })).toBeNull();
  });

  it("shows where Catch reads while the first sync has not finished", async () => {
    show({ ...testData, sync: { state: "starting" }, failure: { kind: "no_data_yet" } });
    expect(await screen.findByRole("heading", { name: "正在找你的对话" })).toBeTruthy();
    const places = await screen.findByRole("list", { name: "Catch 读取的位置" });
    expect(within(places).getByText("/Users/dev/.codex/sessions")).toBeTruthy();
    expect(screen.queryByText("还没有找到对话")).toBeNull();
  });

  it("shows the first import's progress and then the projects it read", async () => {
    const data: FakeData = {
      ...testData,
      sync: { state: "importing", done: 120, total: 480 },
      failure: { kind: "no_data_yet" },
    };
    const api = show(data);
    const progress = await screen.findByRole("progressbar", { name: "导入进度" });
    expect(progress.getAttribute("value")).toBe("120");
    expect(progress.getAttribute("max")).toBe("480");
    expect(screen.getByText("已读 120/480 个文件")).toBeTruthy();

    delete data.failure;
    act(() => api.announce(syncWrote));
    expect(await screen.findByRole("heading", { name: "全部项目" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "正在找你的对话" })).toBeNull();
  });

  it("says why it cannot tell where Catch reads, and retries", async () => {
    const data: FakeData = {
      ...testData,
      sync: { state: "starting" },
      failure: { kind: "no_data_yet" },
    };
    const api = createFakeApi(data);
    const sourceLocations = api.sourceLocations;
    let fail = true;
    vi.spyOn(api, "sourceLocations").mockImplementation(() =>
      fail ? Promise.reject({ kind: "failed", message: "permission denied" }) : sourceLocations(),
    );
    show(data, api);
    expect(await screen.findByText("读不到 Catch 要读取的位置。请重试。")).toBeTruthy();
    fail = false;
    fireEvent.click(within(screen.getByRole("alert")).getByRole("button", { name: "重试" }));
    expect(await screen.findByRole("list", { name: "Catch 读取的位置" })).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("shows what an import has read so far, with its progress", async () => {
    show({ ...testData, sync: { state: "importing", done: 120, total: 480 } });
    // How far it has got shows at the foot of the rail, where the Agents are.
    expect((await screen.findByText("读取中 120/480")).getAttribute("role")).toBe("status");
    expect(await screen.findByText("登录页在 Safari 上白屏，帮我查一下原因。")).toBeTruthy();
  });
});
