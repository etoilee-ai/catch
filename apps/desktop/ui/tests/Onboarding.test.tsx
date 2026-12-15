import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ProjectActivity } from "../src/api";
import { failedSync, syncWrote, testData } from "./fixture";
import { renderApp } from "./renderApp";
import { createFakeApi, type FakeData } from "./support/fakeApi";
import { expectTechnicalDetails } from "./support/technicalDetails";

afterEach(cleanup);

/** How many conversations each agent has in a project, as the engine counts them. */
function totals(project_id: string, agents: Record<string, number>): ProjectActivity {
  return {
    project_id,
    agents: Object.entries(agents).map(([agent, conversations]) => ({
      agent,
      by_span: [],
      conversations,
      in_spans: 0,
    })),
  };
}

/** The first start: the user never entered Catch, and the first read is still going. */
function firstStart(fields: Partial<FakeData> = {}): FakeData {
  return {
    ...testData,
    firstRunDone: false,
    sync: { state: "importing", done: 9, total: 17 },
    // testData's conversations, counted per project and agent.
    projectActivity: [
      totals("/Users/dev/work/storefront", { "claude-code": 1, codex: 1 }),
      totals("/Users/dev/work/billing", { "claude-code": 1 }),
      totals("", { "claude-code": 1 }),
    ],
    ...fields,
  };
}

describe("first run", () => {
  it("shows the projects found so far until the user enters, then opens on home and remembers it", async () => {
    const data = firstStart();
    const api = createFakeApi(data);
    renderApp(data, "zh", api, "home");
    expect(await screen.findByRole("heading", { name: "找到了你的 2 个项目" })).toBeTruthy();
    expect(screen.queryByRole("navigation", { name: "页面" })).toBeNull();
    const found = within(screen.getByRole("list", { name: "找到的项目" })).getAllByRole("listitem");
    expect(found.map((card) => card.querySelector(".onboarding-name")?.textContent)).toEqual([
      "storefront",
      "billing",
      "未归类",
      "其余的记录",
    ]);
    await waitFor(() => expect(found[0]?.textContent).toContain("Claude Code 1 个对话"));
    expect(found[0]?.textContent).toContain("Codex 1 个对话");
    expect(found[1]?.textContent).not.toContain("Codex");
    const progress = within(found[3]!).getByRole("progressbar", { name: "导入进度" });
    expect(progress.getAttribute("aria-valuenow")).toBe("9");
    expect(found[3]?.textContent).toContain("读取中 9/17");
    expect(await screen.findByText("对话和 Markdown 副本保存在本机。")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "进入 Catch" }));
    const pages = await screen.findByRole("navigation", { name: "页面" });
    expect(within(pages).getByRole("button", { name: "首页" }).getAttribute("aria-current")).toBe("true");
    await waitFor(() => expect(api.callsOf("finishFirstRun")).toHaveLength(1));
  });

  it("leaves a count that failed with the sync to the sync's failure shown below the projects", async () => {
    const sync = failedSync("no such table: idx.prompt_choice_alias");
    const count = (error: unknown) => {
      const data = firstStart({ sync });
      const api = createFakeApi(data);
      vi.spyOn(api, "projectActivity").mockRejectedValue(error);
      renderApp(data, "zh", api, "home");
    };
    count({ kind: "store", reason: sync.reason.reason, retryable: true });
    expect(await screen.findByText("暂时无法同步会话")).toBeTruthy();
    expect(await screen.findByRole("heading", { name: "找到了你的 2 个项目" })).toBeTruthy();
    expect(screen.queryByText(/数不了对话/)).toBeNull();
    cleanup();

    count({ kind: "store", reason: { code: "busy" }, retryable: true });
    expect(await screen.findByText(/数不了对话/)).toBeTruthy();
  });

  it("says which anonymous reports leave the computer when this build sends them", async () => {
    const reporting = (diagnostics: boolean, usage: boolean) =>
      firstStart({ telemetry: { diagnostics, usage, diagnostic_id: diagnostics ? "3f9c2a71" : null } });
    const show = (data: FakeData, locale: "zh" | "en") =>
      renderApp(data, locale, createFakeApi(data), "home");
    show(reporting(true, true), "zh");
    expect(
      await screen.findByText(
        "只读取本机记录，对话内容留在本机；会发送匿名错误诊断和使用统计，可在设置中关闭",
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/不上传/)).toBeNull();
    cleanup();
    show(reporting(true, false), "en");
    expect(
      await screen.findByText(
        "Only reads records on this computer and keeps your conversations here; sends anonymous error diagnostics, which you can turn off in Settings",
      ),
    ).toBeTruthy();
    cleanup();
    show(reporting(false, false), "en");
    expect(await screen.findByText("Conversations and Markdown copies stay on this computer.")).toBeTruthy();
  });

  it("says where Catch reads before the first read has found anything, and still lets the user in", async () => {
    const data = firstStart({ failure: { kind: "no_data_yet" } });
    renderApp(data, "zh", createFakeApi(data), "home");
    expect(await screen.findByRole("heading", { name: "正在找你的对话" })).toBeTruthy();
    expect(await screen.findByRole("list", { name: "Catch 读取的位置" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "进入 Catch" }));
    expect(await screen.findByRole("navigation", { name: "页面" })).toBeTruthy();
  });

  it("lets the user in when entering cannot be remembered, says so and remembers it on a retry", async () => {
    const data = firstStart({ writeFailure: { kind: "failed", message: "disk full" } });
    const api = createFakeApi(data);
    renderApp(data, "zh", api, "home");
    fireEvent.click(await screen.findByRole("button", { name: "进入 Catch" }));
    expect(await screen.findByRole("navigation", { name: "页面" })).toBeTruthy();
    expect(await screen.findByText("没能记下你已进入 Catch，下次打开还会先显示引导。请重试。")).toBeTruthy();
    delete data.writeFailure;
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    await waitFor(() => expect(screen.queryByText(/没能记下你已进入 Catch/)).toBeNull());
    expect(api.callsOf("finishFirstRun")).toHaveLength(2);
  });

  it("opens the latest indexed conversation directly from the first screen", async () => {
    const data = firstStart();
    const api = createFakeApi(data);
    renderApp(data, "zh", api, "home");
    fireEvent.click(await screen.findByRole("button", { name: /^最近对话/ }));
    expect(await screen.findByRole("region", { name: "对话" })).toBeTruthy();
    expect(api.callsOf("finishFirstRun")).toHaveLength(1);
  });

  it("shows onboarding once a transient startup error clears", async () => {
    const data = firstStart();
    const status = vi
      .fn<() => Promise<boolean>>()
      .mockRejectedValueOnce(new Error("local settings unavailable"))
      .mockResolvedValue(false);
    const api = createFakeApi(data, { firstRunDone: status });
    renderApp(data, "zh", api, "startup");
    expect(screen.getByRole("heading", { name: "正在打开 Catch" })).toBeTruthy();
    expect(screen.queryByRole("navigation")).toBeNull();
    await screen.findByText("读不到本机设置。请重试。");
    // A sync that finished, as the shell announces it.
    act(() => api.announce(syncWrote));
    expect(await screen.findByRole("button", { name: "进入 Catch" })).toBeTruthy();
  });

  it("does not interrupt work after the user chooses to continue from a startup error", async () => {
    const data = firstStart();
    const status = vi
      .fn<() => Promise<boolean>>()
      .mockRejectedValueOnce(new Error("local settings unavailable"))
      .mockResolvedValue(false);
    const api = createFakeApi(data, { firstRunDone: status });
    renderApp(data, "zh", api, "startup");
    expect(await screen.findByRole("switch", { name: "生成 Markdown 会话库" })).toBeTruthy();
    fireEvent.click(await screen.findByRole("button", { name: "继续进入 Catch" }));
    expect(await screen.findByRole("navigation", { name: "页面" })).toBeTruthy();
    await waitFor(() => expect(api.callsOf("finishFirstRun")).toHaveLength(1));
    act(() => api.announce(syncWrote));
    await waitFor(() => expect(status).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole("button", { name: "进入 Catch" })).toBeNull();
  });

  it("retains discovered projects and shows how to recover a denied source", async () => {
    const data = firstStart({
      sync: {
        state: "synced_with_errors",
        at: null,
        unread: {
          path: "/Users/dev/.codex/sessions",
          agent: "codex",
          agents: ["codex"],
          problem: { code: "system" as const, detail: "Permission denied" },
          count: 1,
          quarantined: false,
          retried: true,
        },
      },
    });
    const api = createFakeApi(data);
    renderApp(data, "zh", api, "home");
    expect(await screen.findByText("无读取权限", { exact: true })).toBeTruthy();
    expectTechnicalDetails("Permission denied (os error 13)");
    expect(screen.getByText("查看授权步骤")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "立即重新扫描" }));
    await waitFor(() => expect(api.callsOf("rescanSources")).toHaveLength(1));
    const found = screen.getByRole("list", { name: "找到的项目" });
    fireEvent.click(within(found).getByRole("button", { name: /^billing/ }));
    expect(await screen.findByRole("navigation", { name: "页面" })).toBeTruthy();
  });

  it("offers installation, custom locations and rescanning after an empty successful read", async () => {
    const data = firstStart({
      projects: [],
      sessions: [],
      sync: { state: "synced", at: 1 },
      pickedDirectory: "/custom/codex",
    });
    const guide = vi.fn<(url: string) => Promise<void>>().mockResolvedValue(undefined);
    const api = createFakeApi(data, { openExternalUrl: guide });
    renderApp(data, "zh", api, "home");
    fireEvent.click(await screen.findByRole("button", { name: "安装 Codex CLI" }));
    await waitFor(() => expect(guide).toHaveBeenCalledWith("https://developers.openai.com/codex/cli"));
    fireEvent.click(screen.getByRole("button", { name: "选择会话位置" }));
    fireEvent.click(screen.getByRole("button", { name: "选择 Codex 会话位置" }));
    await waitFor(() => expect(api.callsOf("setSourceDirectory")).toEqual([["codex", "/custom/codex"]]));
    fireEvent.click(screen.getByRole("button", { name: "立即重新扫描" }));
    await waitFor(() => expect(api.callsOf("rescanSources")).toHaveLength(1));
  });
});

it("keeps a pending Markdown opt-out open so a failed save remains visible", async () => {
  const data = firstStart();
  const api = createFakeApi(data);
  let fail!: () => void;
  vi.spyOn(api, "setMarkdownGeneration").mockImplementation(
    () =>
      new Promise((_, reject) => {
        fail = () => reject(new Error("disk full"));
      }),
  );
  renderApp(data, "zh", api, "home");
  fireEvent.click(await screen.findByRole("button", { name: "管理数据" }));
  fireEvent.click(await screen.findByRole("switch", { name: "生成 Markdown 会话库" }));
  await waitFor(() => expect(fail).toBeDefined());
  expect(screen.getByRole("button", { name: /^最近对话/ }).hasAttribute("disabled")).toBe(true);
  const collapse = screen.getByRole("button", { name: "收起" });
  expect(collapse.hasAttribute("disabled")).toBe(true);
  fireEvent.keyDown(collapse, { key: "Escape" });
  await act(async () => fail());
  expect(await screen.findByText(/无法更改自动更新设置/)).toBeTruthy();
});

it("keeps a failed Markdown choice visible across automatic startup recovery", async () => {
  const data = firstStart();
  const status = vi
    .fn<() => Promise<boolean>>()
    .mockRejectedValueOnce(new Error("busy"))
    .mockResolvedValue(false);
  const api = createFakeApi(data, { firstRunDone: status });
  let fail!: () => void;
  vi.spyOn(api, "setMarkdownGeneration").mockImplementation(
    () =>
      new Promise((_, reject) => {
        fail = () => reject(new Error("disk full"));
      }),
  );
  renderApp(data, "zh", api, "startup");
  fireEvent.click(await screen.findByRole("switch", { name: "生成 Markdown 会话库" }));
  await waitFor(() => expect(fail).toBeDefined());
  act(() => api.announce(syncWrote));
  await waitFor(() => expect(status).toHaveBeenCalledTimes(2));
  await act(async () => fail());
  expect(await screen.findByText(/无法更改自动更新设置/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "重试" }));
  expect(await screen.findByRole("button", { name: "进入 Catch" })).toBeTruthy();
});
