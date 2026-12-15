import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { editedProject, testData } from "./fixture";
import { chooseForProject, renderApp, settingsProjectRow, settingsProjects } from "./renderApp";
import { afterWrite } from "./support/engine-answers";
import { createFakeApi, type FakeData } from "./support/fakeApi";

afterEach(cleanup);
const projectId = "/Users/dev/work/storefront";
const billing = "/Users/dev/work/billing";

/** The fake over a copy of `data`, whose project edits the engine's next reads answer. */
function editing(data: FakeData = testData) {
  const own = { ...data };
  const api = afterWrite(createFakeApi(own), "changeProject", (id, changes) =>
    editedProject(own, id, changes),
  );
  return { data: own, api };
}

/** The color storefront's row in settings shows. */
async function rowColor() {
  const row = await settingsProjectRow("~/work/storefront");
  return row.querySelector(".settings-row .project-square")?.getAttribute("data-project-color");
}

/** Hold a real query's captured result; a later write must supersede this old read. */
function delayedRead<T>(read: () => Promise<T>) {
  let delay = false;
  let resume: (() => void) | undefined;
  return {
    read: async () => {
      const value = await read();
      if (delay) {
        delay = false;
        await new Promise<void>((resolve) => (resume = resolve));
      }
      return value;
    },
    pause: () => (delay = true),
    get pending() {
      return resume !== undefined;
    },
    release: async () => {
      await act(async () => {
        resume?.();
        resume = undefined;
      });
    },
  };
}

async function editor() {
  await chooseForProject("~/work/storefront", "改名称和颜色");
  return screen.getByRole("form", { name: "改名称和颜色" });
}

describe("settings writes racing with DataChanged reads", () => {
  it("writes only the edited color when a delayed refresh changes the untouched name and purpose", async () => {
    const { data, api } = editing();
    const projects = delayedRead(api.listProjects);
    const changeProject = vi.fn<typeof api.changeProject>(api.changeProject);
    renderApp(data, "zh", { ...api, listProjects: projects.read, changeProject });
    const form = await editor();
    fireEvent.click(within(form).getByRole("radio", { name: "蓝" }));

    projects.pause();
    // Another Catch renames storefront and says what it is for.
    editedProject(data, projectId, [
      { kind: "name", value: "同步后的名称" },
      { kind: "purpose", value: "同步后的用途" },
    ]);
    act(() => api.announce({ edits: true }));
    await waitFor(() => expect(projects.pending).toBe(true));
    expect(within(form).getByRole("radio", { name: "蓝" })).toHaveProperty("checked", true);
    await projects.release();
    expect(
      await within(await settingsProjectRow("~/work/storefront")).findByText("同步后的名称"),
    ).toBeTruthy();
    fireEvent.click(within(form).getByRole("button", { name: "保存" }));
    await waitFor(() => expect(changeProject).toHaveBeenCalledTimes(1));
    expect(changeProject).toHaveBeenCalledWith(
      projectId,
      [{ kind: "color", value: "blue" }],
      expect.any(String),
    );
    await waitFor(() => expect(screen.queryByRole("form", { name: "改名称和颜色" })).toBeNull());
    expect(await rowColor()).toBe("blue");
  });

  it("keeps a real name draft, omits a reverted purpose, and ignores an older read after the deferred save", async () => {
    const { data, api } = editing({
      ...testData,
      overviews: { [projectId]: { purpose: { text: "原用途", source: "edited" } } },
    });
    const projects = delayedRead(api.listProjects);
    let finish = async () => {};
    const changeProject = vi.fn<typeof api.changeProject>(
      (id, changes, receipt) =>
        new Promise<void>((resolve) => {
          finish = async () => {
            await api.changeProject(id, changes, receipt);
            resolve();
          };
        }),
    );
    renderApp(data, "zh", { ...api, listProjects: projects.read, changeProject });
    const form = await editor();
    const name = within(form).getByRole("textbox", { name: "名称" });
    const purpose = await within(form).findByRole("textbox", { name: "这是做什么的" });
    await waitFor(() => expect(purpose).toHaveProperty("value", "原用途"));
    fireEvent.change(name, { target: { value: "本次改名" } });
    fireEvent.change(purpose, { target: { value: "临时草稿" } });
    fireEvent.change(purpose, { target: { value: "原用途" } });
    // Another Catch gives storefront a color and a new purpose.
    editedProject(data, projectId, [
      { kind: "color", value: "red" },
      { kind: "purpose", value: "后台新用途" },
    ]);
    act(() => api.announce({ edits: true }));
    await waitFor(() =>
      expect(
        form.closest("li")?.querySelector(".settings-row .project-square[data-project-color='red']"),
      ).toBeTruthy(),
    );
    expect(name).toHaveProperty("value", "本次改名");
    fireEvent.click(within(form).getByRole("button", { name: "保存" }));
    await waitFor(() => expect(changeProject).toHaveBeenCalledTimes(1));
    expect(changeProject).toHaveBeenCalledWith(
      projectId,
      [{ kind: "name", value: "本次改名" }],
      expect.any(String),
    );
    expect(name).toHaveProperty("disabled", true);
    expect(purpose).toHaveProperty("disabled", true);
    expect(within(form).getByRole("radio", { name: "蓝" })).toHaveProperty("disabled", true);

    projects.pause();
    // A sync wrote something, so the projects are read again.
    act(() => api.announce({ sync: true, data: true }));
    await waitFor(() => expect(projects.pending).toBe(true));
    await act(() => finish());
    await waitFor(() => expect(screen.queryByRole("form", { name: "改名称和颜色" })).toBeNull());
    expect(await within(await settingsProjects()).findByText("本次改名")).toBeTruthy();
    await projects.release();
    expect(within(await settingsProjects()).getByText("本次改名")).toBeTruthy();
    expect(await rowColor()).toBe("red");
    expect(changeProject).toHaveBeenCalledTimes(1);
  });

  it("keeps exclusion pending during refresh and never restores an old directory list after the write", async () => {
    // As the engine answers: excluding storefront deletes its 2 conversations.
    const data: FakeData = {
      ...testData,
      pickedDirectory: projectId,
      excluded: { [projectId]: { dir: projectId, deleted: 2 } },
    };
    const api = createFakeApi(data);
    const dirs = delayedRead(api.excludedDirs);
    let finish = async () => {};
    const excludeDir = vi.fn<typeof api.excludeDir>(
      (dir) =>
        new Promise((resolve) => {
          finish = async () => {
            data.excludedDirs = [...data.excludedDirs, dir];
            resolve(await api.excludeDir(dir));
          };
        }),
    );
    renderApp(data, "zh", { ...api, excludedDirs: dirs.read, excludeDir });
    await settingsProjects();
    fireEvent.click(await screen.findByRole("button", { name: "添加" }));
    fireEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", { name: "排除并删除" }),
    );
    expect(await screen.findByText("正在排除 ~/work/storefront")).toBeTruthy();
    dirs.pause();
    // Another change the user made reads the directories again.
    act(() => api.announce({ edits: true }));
    await waitFor(() => expect(dirs.pending).toBe(true));
    expect(screen.getByRole("button", { name: "添加" })).toHaveProperty("disabled", true);
    expect(excludeDir).toHaveBeenCalledTimes(1);
    await act(() => finish());
    expect(await screen.findByRole("button", { name: `移除 ${projectId}` })).toBeTruthy();
    await dirs.release();
    expect(screen.getByRole("button", { name: `移除 ${projectId}` })).toBeTruthy();
    expect(screen.getByText("已不再读取 ~/work/storefront，删除了 2 个会话")).toBeTruthy();
    expect(excludeDir).toHaveBeenCalledTimes(1);
  });

  it("keeps the confirmed merge pending and never resurrects its source from an older project read", async () => {
    const data: FakeData = { ...testData };
    const api = createFakeApi(data);
    const projects = delayedRead(api.listProjects);
    let finish = async () => {};
    const mergeProject = vi.fn<typeof api.mergeProject>(
      (source, target, receipt) =>
        new Promise<void>((resolve) => {
          finish = async () => {
            // As the engine answers once the merge is written: billing is no longer listed, its
            // conversation is in storefront, and storefront names what was merged into it.
            data.sessions = data.sessions.map((session) =>
              session.project_id === source ? { ...session, project_id: target } : session,
            );
            data.projects = data.projects
              .filter((project) => project.id !== source)
              .map((project) => (project.id === target ? { ...project, session_count: 3 } : project));
            data.projectChanges = [
              { project_id: target, merged: [{ id: source, name: "billing" }], placed_by_hand: 0 },
            ];
            await api.mergeProject(source, target, receipt);
            resolve();
          };
        }),
    );
    renderApp(data, "zh", { ...api, listProjects: projects.read, mergeProject });
    const row = await chooseForProject("~/work/storefront", "和另一个项目合并");
    fireEvent.click(within(row).getByRole("button", { name: "选要合进来的项目" }));
    fireEvent.click(within(row).getByRole("menuitemradio", { name: "billing（~/work/billing）" }));
    const confirm = within(row).getByRole("alertdialog");
    const merge = within(confirm).getByRole("button", { name: "合并" });
    await waitFor(() => expect(merge).toHaveProperty("disabled", false));
    fireEvent.click(merge);
    await waitFor(() => expect(merge.getAttribute("aria-busy")).toBe("true"));
    const picker = within(row).getByRole("button", { name: "billing（~/work/billing）" });
    expect(picker).toHaveProperty("disabled", true);
    fireEvent.click(picker);
    expect(within(row).queryByRole("menu")).toBeNull();
    projects.pause();
    act(() => api.announce({ sync: true, data: true }));
    await waitFor(() => expect(projects.pending).toBe(true));
    expect(within(confirm).getByRole("button", { name: "合并" }).getAttribute("aria-busy")).toBe("true");
    expect(mergeProject).toHaveBeenCalledExactlyOnceWith(billing, projectId, expect.any(String));
    await act(() => finish());
    const card = await settingsProjects();
    await waitFor(() => expect(within(card).queryByText("billing")).toBeNull());
    await projects.release();
    expect(within(card).queryByText("billing")).toBeNull();
    expect(await within(row).findByRole("button", { name: "2 个目录已合并" })).toBeTruthy();
    expect(mergeProject).toHaveBeenCalledTimes(1);
  });
});
