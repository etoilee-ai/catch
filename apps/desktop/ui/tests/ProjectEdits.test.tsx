import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Project, ProjectChange } from "../src/api";
import { editedProject, failedSync, testData } from "./fixture";
import {
  chooseForProject,
  leaveSettings,
  openProject,
  renderApp,
  settingsProjectRow,
  settingsProjects,
} from "./renderApp";
import { afterWrite } from "./support/engine-answers";
import { createFakeApi, type FakeData } from "./support/fakeApi";
import { sentenceText } from "./support/technicalDetails";

afterEach(cleanup);

/** The fake over `data`, whose project edits the engine's next reads answer (`editedProject`). */
function editing(data: FakeData, found: Pick<FakeData, "projects" | "overviews"> = testData) {
  return afterWrite(createFakeApi(data), "changeProject", (projectId, changes) =>
    editedProject(data, projectId, changes, found),
  );
}

/** The app on `editing` over a copy of `data`, which the test's edits change. */
function render(data: FakeData = testData) {
  const own = { ...data };
  const api = editing(own);
  renderApp(own, "zh", api);
  return api;
}

/** Chooses `item` from the ··· menu of `name`'s row in settings. */
async function choose(name: string, item: string) {
  await settingsProjects();
  fireEvent.click(await screen.findByRole("button", { name: `「${name}」的更多操作` }));
  fireEvent.click(screen.getByRole("menuitem", { name: item }));
}

async function openEditor(name = "storefront") {
  await choose(name, "改名称和颜色");
  return screen.getByRole("form", { name: "改名称和颜色" });
}

describe("project edits", () => {
  it("still says a hide failed while the sync's recovery explains the failed reads", async () => {
    const sync = failedSync("no such table: idx.prompt_choice_alias");
    const data = { ...testData, sync };
    const api = createFakeApi(data, {
      changeProject: () => Promise.reject({ kind: "store", reason: sync.reason.reason, retryable: true }),
    });
    renderApp(data, "zh", api);
    await choose("storefront", "不再显示这个项目");
    fireEvent.click(screen.getByRole("button", { name: "不再显示" }));
    expect(await screen.findByText(/^没能隐藏/)).toBeTruthy();
    expect(api.callsOf("changeProject")).toEqual([
      ["/Users/dev/work/storefront", [{ kind: "hidden", value: true }], expect.any(String)],
    ]);
  });

  it("shows a project's folder, and says so when the project left the list since it was read", async () => {
    const api = createFakeApi(testData);
    const reveal = vi.spyOn(api, "revealProject");
    reveal.mockRejectedValueOnce({ kind: "project_not_listed", path: "/Users/dev/work/billing" });
    const listProjects = () => api.callsOf("listProjects").length;
    renderApp(testData, "zh", api);
    await settingsProjectRow("~/work/billing");
    const read = listProjects();
    const row = await chooseForProject("~/work/billing", "在 Finder 中显示");
    expect((await within(row).findByRole("alert")).textContent).toBe(
      "~/work/billing 已不在项目列表里，正在重新读取列表",
    );
    expect(reveal).toHaveBeenCalledWith("/Users/dev/work/billing");
    // The list is read again, so a project that really left it drops its row.
    await waitFor(() => expect(listProjects()).toBeGreaterThan(read));
  });

  it("keeps the purpose field closed until the purpose is read, and offers a retry when it cannot be", async () => {
    const api = createFakeApi(testData);
    let fail = true;
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    renderApp(testData, "zh", {
      ...api,
      projectOverview: async (projectId) => {
        await held;
        if (fail) throw { kind: "failed", message: "database is locked" };
        return api.projectOverview(projectId);
      },
    });
    const form = await openEditor();
    // While it is read the field shows its frame and a spinner, and cannot take typing.
    expect(within(form).getByRole("status", { name: "正在读取原来的描述" })).toBeTruthy();
    expect(within(form).queryByRole("textbox", { name: "这是做什么的" })).toBeNull();
    release();
    expect(await within(form).findByText(/读不到原来的描述，暂时不能修改/)).toBeTruthy();
    expect(within(form).getByRole("textbox", { name: "这是做什么的" }).hasAttribute("disabled")).toBe(true);
    fail = false;
    fireEvent.click(within(form).getByRole("button", { name: "重试" }));
    const purpose = await within(form).findByRole("textbox", { name: "这是做什么的" });
    await waitFor(() => expect(purpose.hasAttribute("disabled")).toBe(false));
  });

  it("keeps a purpose draft editable and saves it after a background read fails", async () => {
    const api = createFakeApi(testData);
    const overview = vi.spyOn(api, "projectOverview");
    renderApp(testData, "zh", api);
    const form = await openEditor();
    const purpose = await within(form).findByRole<HTMLTextAreaElement>("textbox", { name: "这是做什么的" });
    await waitFor(() => expect(purpose.disabled).toBe(false));
    fireEvent.change(purpose, { target: { value: "我的描述草稿" } });
    overview.mockRejectedValueOnce({ kind: "failed", message: "database is locked" });
    await act(async () => api.announce({ edits: true }));
    await waitFor(() => expect(overview).toHaveBeenCalledTimes(2));
    expect(purpose.disabled).toBe(false);
    expect(purpose.value).toBe("我的描述草稿");
    fireEvent.click(within(form).getByRole("button", { name: "保存" }));
    await waitFor(() =>
      expect(api.callsOf("changeProject")).toEqual([
        ["/Users/dev/work/storefront", [{ kind: "purpose", value: "我的描述草稿" }], expect.any(String)],
      ]),
    );
    await waitFor(() => expect(screen.queryByRole("form", { name: "改名称和颜色" })).toBeNull());
  });

  it("renames a project, gives it a color and says what it is for", async () => {
    const api = render();
    const form = await openEditor();
    fireEvent.change(within(form).getByRole("textbox", { name: "名称" }), { target: { value: " 网店 " } });
    fireEvent.click(within(form).getByRole("radio", { name: "蓝" }));
    fireEvent.change(within(form).getByRole("textbox", { name: "这是做什么的" }), {
      target: { value: "卖咖啡豆的网店" },
    });
    fireEvent.click(within(form).getByRole("button", { name: "保存" }));

    const card = await settingsProjects();
    expect(await within(card).findByText("网店")).toBeTruthy();
    expect(screen.queryByRole("form", { name: "改名称和颜色" })).toBeNull();
    leaveSettings();
    await openProject(/^网店/);
    expect(await screen.findByRole("heading", { name: "网店" })).toBeTruthy();
    expect(
      screen.getByRole("button", { name: /^网店/ }).querySelector('[data-project-color="blue"]'),
    ).not.toBeNull();
    expect((await screen.findByText("卖咖啡豆的网店")).getAttribute("title")).toBe("你写的");

    // An empty name and purpose put back what Catch finds by itself; the color stays.
    const again = await openEditor("网店");
    fireEvent.change(within(again).getByRole("textbox", { name: "名称" }), { target: { value: "" } });
    fireEvent.change(within(again).getByRole("textbox", { name: "这是做什么的" }), {
      target: { value: " " },
    });
    fireEvent.click(within(again).getByRole("button", { name: "保存" }));
    expect(await within(await settingsProjects()).findByText("storefront")).toBeTruthy();
    // The name is sent without its blanks; blank fields ask for what Catch finds by itself.
    expect(api.callsOf("changeProject").map(([, changes]) => changes)).toEqual([
      [
        { kind: "name", value: "网店" },
        { kind: "color", value: "blue" },
        { kind: "purpose", value: "卖咖啡豆的网店" },
      ],
      [
        { kind: "name", value: null },
        { kind: "purpose", value: null },
      ],
    ]);
    leaveSettings();
    expect(await screen.findByRole("heading", { name: "storefront" })).toBeTruthy();
    expect(await screen.findByText("网店前端：商品页、购物车和结算。")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: /^storefront/ }).querySelector('[data-project-color="blue"]'),
    ).not.toBeNull();
  });

  it("changes nothing when the form is cancelled", async () => {
    const api = render();
    const form = await openEditor();
    fireEvent.change(within(form).getByRole("textbox", { name: "名称" }), { target: { value: "网店" } });
    fireEvent.click(within(form).getByRole("button", { name: "取消" }));
    expect(screen.queryByRole("form", { name: "改名称和颜色" })).toBeNull();
    expect(within(await settingsProjects()).getByText("storefront")).toBeTruthy();
    expect(api.callsOf("changeProject")).toEqual([]);
  });

  it("keeps the editor open until the writer's event reloads its saved values", async () => {
    const data = { ...testData };
    const api = editing(data);
    let announce: (() => void) | undefined;
    renderApp(data, "zh", {
      ...api,
      onDataChanged: (listener) =>
        api.onDataChanged((changes, receipts) => {
          announce = () => listener(changes, receipts);
        }),
    });
    const form = await openEditor();
    fireEvent.change(within(form).getByRole("textbox", { name: "名称" }), { target: { value: "网店" } });
    await act(async () => fireEvent.click(within(form).getByRole("button", { name: "保存" })));
    expect(announce).toBeDefined();
    expect(screen.queryByRole("form", { name: "改名称和颜色" })).toBe(form);

    await act(async () => announce?.());
    expect(await within(await settingsProjects()).findByText("网店")).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole("form", { name: "改名称和颜色" })).toBeNull());
  });

  it("offers no change for unclassified conversations, only putting them into a project", async () => {
    renderApp(testData, "zh", createFakeApi(testData));
    const card = await settingsProjects();
    expect(await within(card).findByText("未归类 · 默认分组")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "「未归类」的更多操作" })).toBeNull();
    expect(within(card).getByRole("button", { name: "归到项目" })).toBeTruthy();

    leaveSettings();
    await openProject(/未归类/);
    expect(await screen.findByText("在主目录、桌面等不属于任何项目的目录里开始的对话。")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "编辑" })).toBeNull();
  });

  it("stops showing a project after saying it can be undone, and shows it again", async () => {
    const api = render();
    await choose("storefront", "不再显示这个项目");
    const confirm = screen.getByRole("alertdialog", { name: "不再显示「storefront」？" });
    expect(confirm.textContent).toMatch(/可以撤销/);
    expect(within(confirm).getByText("~/work/storefront")).toBeTruthy();
    fireEvent.click(within(confirm).getByRole("button", { name: "不再显示" }));

    const card = await settingsProjects();
    await waitFor(() => expect(within(card).queryByText("storefront")).toBeNull());
    const toggle = screen.getByRole("button", { name: "已隐藏的项目（1）" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(toggle);
    fireEvent.click(screen.getByRole("button", { name: /^重新显示「storefront」/ }));

    expect(await within(card).findByText("storefront")).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole("button", { name: /已隐藏的项目/ })).toBeNull());
    expect(api.callsOf("changeProject").map(([id, changes]) => [id, changes])).toEqual([
      ["/Users/dev/work/storefront", [{ kind: "hidden", value: true }]],
      ["/Users/dev/work/storefront", [{ kind: "hidden", value: false }]],
    ]);
  });

  it("keeps the hidden row busy until the writer announces the edit, then reloads once", async () => {
    const data = { ...testData };
    const api = editing(data);
    const listProjects = vi.spyOn(api, "listProjects");
    let announce: (() => void) | undefined;
    renderApp(data, "zh", {
      ...api,
      onDataChanged: (listener) =>
        api.onDataChanged((changes, receipts) => {
          announce = () => listener(changes, receipts);
        }),
    });
    await choose("storefront", "不再显示这个项目");
    const before = listProjects.mock.calls.length;
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "不再显示" })));
    expect(announce).toBeDefined();
    expect(listProjects).toHaveBeenCalledTimes(before);
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "不再显示" }).getAttribute("aria-busy")).toBe("true"),
    );

    await act(async () => announce?.());
    await screen.findByRole("button", { name: "已隐藏的项目（1）" });
    expect(listProjects).toHaveBeenCalledTimes(before + 1);
  });

  it("lets the user dismiss a confirmed hide if rereading its list fails", async () => {
    const data = { ...testData };
    const api = editing(data);
    const listProjects = vi.spyOn(api, "listProjects");
    renderApp(data, "zh", api);
    await choose("storefront", "不再显示这个项目");
    listProjects.mockRejectedValueOnce(new Error("read failed"));
    fireEvent.click(screen.getByRole("button", { name: "不再显示" }));
    await screen.findByText("项目没能刷新，下面是上次读到的。请重试。");
    const panel = screen.getByRole("alertdialog", { name: "不再显示「storefront」？" });
    const cancel = within(panel).getByRole<HTMLButtonElement>("button", { name: "取消" });
    await waitFor(() => expect(cancel.disabled).toBe(false));
    fireEvent.click(cancel);
    expect(screen.queryByRole("alertdialog", { name: "不再显示「storefront」？" })).toBeNull();
  });

  it("points to settings once every project is hidden, where they can be shown again", async () => {
    const [project] = testData.projects;
    const sessions = testData.sessions.filter((session) => session.project_id === project?.id);
    if (project === undefined) throw new Error("the development data has projects");
    const data = { ...testData, projects: [project], sessions };
    renderApp(data, "zh", editing(data, data));
    await choose("storefront", "不再显示这个项目");
    fireEvent.click(screen.getByRole("button", { name: "不再显示" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "已隐藏的项目（1）" })).toBeTruthy());
    leaveSettings();

    expect(await screen.findByText("项目都已隐藏")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "去设置" }));
    fireEvent.click(await screen.findByRole("button", { name: "已隐藏的项目（1）" }));
    fireEvent.click(screen.getByRole("button", { name: /^重新显示「storefront」/ }));
    await waitFor(() => expect(screen.queryByRole("button", { name: /已隐藏的项目/ })).toBeNull());
    leaveSettings();
    await openProject("storefront");
    expect(await screen.findByRole("heading", { name: "storefront" })).toBeTruthy();
  });

  it("offers to show again a hidden project whose conversations are all archived", async () => {
    const billing = "/Users/dev/work/billing";
    const sessions = testData.sessions.map((session) =>
      session.project_id === billing ? { ...session, archived: true } : session,
    );
    const hidden = testData.projects.filter((project) => project.id === billing);
    // As the engine lists them: billing is hidden, the archived conversations only when asked for.
    const data: FakeData = {
      ...testData,
      sessions,
      projects: testData.projects.filter((project) => project.id !== billing),
      hiddenProjects: hidden,
      sessionPage: (projectId, agent, archived, limit) => {
        const found = data.sessions.filter(
          (session) =>
            (projectId === null || session.project_id === projectId) &&
            (agent === null || session.agent === agent) &&
            (archived || !session.archived),
        );
        return { sessions: found.slice(0, limit), total: found.length };
      },
    };
    // Shown again, billing is still not listed: it holds only archived conversations.
    const api = afterWrite(createFakeApi(data), "changeProject", () => {
      data.hiddenProjects = [];
    });
    renderApp(data, "zh", api);
    await settingsProjects();
    fireEvent.click(await screen.findByRole("button", { name: "已隐藏的项目（1）" }));
    fireEvent.click(screen.getByRole("button", { name: /^重新显示「billing」/ }));
    await waitFor(() => expect(screen.queryByRole("button", { name: /已隐藏的项目/ })).toBeNull());
    leaveSettings();

    // Shown again, its conversations are still archived: listed only when asked.
    expect(screen.queryByRole("button", { name: /^billing/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /^全部项目/ }));
    expect(await screen.findByText("登录页在 Safari 上白屏，帮我查一下原因。")).toBeTruthy();
    expect(screen.queryByText("把发票导出改成按月分组")).toBeNull();
    fireEvent.click(await screen.findByRole("button", { name: "更多选项" }));
    fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "显示已归档对话" }));
    expect(await screen.findByText("把发票导出改成按月分组")).toBeTruthy();
    expect(api.callsOf("changeProject").map(([id, changes]) => [id, changes])).toEqual([
      [billing, [{ kind: "hidden", value: false }]],
    ]);
    expect(api.callsOf("listSessions").at(-1)?.slice(0, 3)).toEqual([null, null, true]);
  });

  it("says every project is hidden only once it has read the hidden ones", async () => {
    const data: FakeData = { ...testData, projects: [], sessions: [] };
    const api = createFakeApi(data);
    let answer: ((hidden: Project[]) => void) | undefined;
    renderApp(data, "zh", {
      ...api,
      hiddenProjects: () => new Promise<Project[]>((resolve) => (answer = resolve)),
    });
    expect(await screen.findByLabelText("正在读取会话")).toBeTruthy();
    expect(screen.queryByText("还没有找到对话")).toBeNull();

    const [project] = testData.projects;
    if (project === undefined) throw new Error("the development data has projects");
    answer?.([project]);
    expect(await screen.findByText("项目都已隐藏")).toBeTruthy();
    expect(screen.queryByLabelText("正在读取会话")).toBeNull();
  });

  it("offers to show hidden projects again while a sync problem leaves nothing else to show", async () => {
    // Every project is hidden, the sync stopped, and nothing but hidden conversations was read.
    const data: FakeData = {
      ...testData,
      projects: [],
      hiddenProjects: testData.projects.filter((each) => each.id !== ""),
      sessions: testData.sessions.filter((session) => session.project_id !== ""),
      sync: failedSync("File exists (os error 17)"),
    };
    renderApp(data, "zh", createFakeApi(data));
    expect(await screen.findByText("同步未完成")).toBeTruthy();
    await settingsProjects();
    fireEvent.click(await screen.findByRole("button", { name: "已隐藏的项目（2）" }));
    expect(screen.getAllByRole("button", { name: /^重新显示「/ })).toHaveLength(2);
  });

  it("does not repeat a sync problem that also keeps hidden projects from being read", async () => {
    const reason = "File exists (os error 17)";
    const data: FakeData = {
      ...testData,
      sync: failedSync(reason),
      failure: { kind: "store", reason: { code: "system", detail: reason }, retryable: true },
    };
    const api = createFakeApi(data);
    renderApp(data, "zh", api);
    expect(await screen.findByText("暂时无法同步会话")).toBeTruthy();
    await waitFor(() => expect(api.callsOf("hiddenProjects").length).toBeGreaterThan(0));
    await new Promise((settled) => setTimeout(settled, 0));
    expect(screen.queryByText(/^读不到已隐藏的项目/)).toBeNull();
    expect(screen.getAllByRole("button", { name: "重试" })).toHaveLength(1);
  });

  it("says in settings why hidden projects cannot be read, and reads them on a retry", async () => {
    const data: FakeData = { ...testData };
    let hiddenFailure: unknown = { kind: "failed", message: "database is locked" };
    const api = createFakeApi(data);
    renderApp(data, "zh", {
      ...api,
      hiddenProjects: () => (hiddenFailure === null ? api.hiddenProjects() : Promise.reject(hiddenFailure)),
    });
    await settingsProjects();
    const problem = await screen.findByText("读不到已隐藏的项目。请重试。");

    hiddenFailure = null;
    fireEvent.click(within(problem.parentElement as HTMLElement).getByRole("button", { name: "重试" }));
    await waitFor(() => expect(screen.queryByText(/^读不到已隐藏的项目/)).toBeNull());
  });

  it("says why a change was not saved, keeps what was typed, and saves on a retry", async () => {
    const data: FakeData = {
      ...testData,
      writeFailure: { kind: "failed", message: "另一个 Catch 正在写入" },
    };
    const api = editing(data);
    renderApp(data, "zh", api);
    const form = await openEditor();
    fireEvent.change(within(form).getByRole("textbox", { name: "名称" }), { target: { value: "网店" } });
    const save = within(form).getByRole("button", { name: "保存" });
    fireEvent.click(save);
    expect(sentenceText(await within(form).findByRole("alert"))).toBe("没能保存。请重试。");
    expect(within(form).getByRole("textbox", { name: "名称" })).toHaveProperty("value", "网店");

    delete data.writeFailure;
    fireEvent.click(save);
    expect(await within(await settingsProjects()).findByText("网店")).toBeTruthy();
    expect(api.callsOf("changeProject").map(([, changes]) => changes)).toEqual([
      [{ kind: "name", value: "网店" }],
      [{ kind: "name", value: "网店" }],
    ]);
  });

  it("sends a save once, as one change, and cannot send it again while it is being saved", async () => {
    const data: FakeData = { ...testData };
    const api = editing(data);
    let finish = () => {};
    const calls: ProjectChange[][] = [];
    renderApp(data, "zh", {
      ...api,
      changeProject: (projectId, changes, receipt) => {
        calls.push(changes);
        return new Promise<void>((resolve) => {
          finish = () => void api.changeProject(projectId, changes, receipt).then(resolve);
        });
      },
    });
    const form = await openEditor();
    fireEvent.change(within(form).getByRole("textbox", { name: "名称" }), { target: { value: "网店" } });
    fireEvent.change(within(form).getByRole("textbox", { name: "这是做什么的" }), {
      target: { value: "卖咖啡豆的网店" },
    });
    fireEvent.click(within(form).getByRole("button", { name: "保存" }));

    const saving = within(form).getByRole("button", { name: "保存" });
    await waitFor(() => expect(saving.getAttribute("aria-busy")).toBe("true"));
    expect(saving.getAttribute("aria-disabled")).toBe("true");
    expect(within(form).getByRole("button", { name: "取消" })).toHaveProperty("disabled", true);
    fireEvent.click(saving);
    // Every field the user changed goes in one write, so a save is kept whole or not at all.
    expect(calls).toEqual([
      [
        { kind: "name", value: "网店" },
        { kind: "purpose", value: "卖咖啡豆的网店" },
      ],
    ]);
    finish();
    expect(await within(await settingsProjects()).findByText("网店")).toBeTruthy();
  });
});
