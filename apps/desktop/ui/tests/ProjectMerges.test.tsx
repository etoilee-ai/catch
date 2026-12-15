import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Project, ProjectChanges, Session } from "../src/api";
import { editedProject, failedSync, testData } from "./fixture";
import {
  chooseForProject,
  leaveSettings,
  openProject,
  rail,
  renderApp,
  settingsProjectRow,
  settingsProjects,
} from "./renderApp";
import { afterWrite } from "./support/engine-answers";
import { createFakeApi, type FakeData } from "./support/fakeApi";
import { sentenceText } from "./support/technicalDetails";

afterEach(cleanup);

const storefront = "~/work/storefront";
const billing = "~/work/billing";
const BILLING = "/Users/dev/work/billing";

/** `changes` with the entry of `projectId` passed through `change`; an entry left empty goes. */
function changed(
  changes: ProjectChanges[] | undefined,
  projectId: string,
  change: (entry: ProjectChanges) => ProjectChanges,
): ProjectChanges[] {
  const entry = changes?.find((each) => each.project_id === projectId) ?? {
    project_id: projectId,
    merged: [],
    placed_by_hand: 0,
  };
  const next = change(entry);
  const others = (changes ?? []).filter((each) => each.project_id !== projectId);
  return next.merged.length === 0 && next.placed_by_hand === 0 ? others : [...others, next];
}

/**
 * The fake over a copy of `base`, with the engine's answers to project edits and merges, as a test
 * states them: a merged project leaves the list, its conversations show in the project it went
 * into, which names it among what was merged into it; undoing the merge brings both back as they
 * were. A project merged again, from where it was merged before, moves from there.
 */
function merging(base: FakeData) {
  const data: FakeData = { ...base };
  const merged = new Map<string, { project: Project; sessions: string[]; into: string }>();
  const move = (ids: string[], to: string) => {
    data.sessions = data.sessions.map((session) =>
      ids.includes(session.session_id) ? { ...session, project_id: to } : session,
    );
  };
  const count = (projectId: string, by: number) => {
    data.projects = data.projects.map((project) =>
      project.id === projectId ? { ...project, session_count: project.session_count + by } : project,
    );
  };
  const unlist = (source: string, from: string) => {
    data.projectChanges = changed(data.projectChanges, from, (entry) => ({
      ...entry,
      merged: entry.merged.filter((each) => each.id !== source),
    }));
  };
  let api = afterWrite(createFakeApi(data), "changeProject", (projectId, changes) =>
    editedProject(data, projectId, changes, base),
  );
  api = afterWrite(api, "mergeProject", (source, into) => {
    const before = merged.get(source);
    const project = before?.project ?? data.projects.find((each) => each.id === source)!;
    const sessions = [
      ...(before?.sessions ?? []),
      ...data.sessions.filter((session) => session.project_id === source).map((each) => each.session_id),
    ];
    if (before !== undefined) {
      unlist(source, before.into);
      count(before.into, -before.sessions.length);
    }
    merged.set(source, { project, sessions, into });
    move(sessions, into);
    data.projects = data.projects.filter((each) => each.id !== source);
    count(into, sessions.length);
    data.projectChanges = changed(
      (data.projectChanges ?? []).filter((each) => each.project_id !== source),
      into,
      (entry) => ({ ...entry, merged: [...entry.merged, { id: source, name: project.name }] }),
    );
  });
  api = afterWrite(api, "unmergeProject", (source) => {
    const { project, sessions, into } = merged.get(source)!;
    merged.delete(source);
    move(sessions, source);
    count(into, -sessions.length);
    unlist(source, into);
    const order = (each: Project) => base.projects.findIndex((candidate) => candidate.id === each.id);
    data.projects = [...data.projects, project].sort((a, b) => order(a) - order(b));
  });
  return { data, api };
}

/** The app on `merging` over `data`. */
function renderMerging(data: FakeData) {
  const merges = merging(data);
  renderApp(merges.data, "zh", merges.api);
  return merges;
}

/**
 * The fake over a copy of `base`, with the engine's answers to putting the unclassified
 * conversation s4 into billing by hand and moving it back: in billing, it is counted there and
 * listed as placed by hand, and no conversation is left unclassified; moved back, all is as before.
 */
function placing(base: FakeData) {
  const data: FakeData = { ...base };
  const before = { sessions: base.sessions, projects: base.projects, placed: {}, projectChanges: [] };
  const api = afterWrite(createFakeApi(data), "placeSession", (_agent, sessionId, projectId) =>
    projectId === null ? Object.assign(data, before) : placedInBilling(data, sessionId),
  );
  return { data, api };
}

/** `data` once conversation `sessionId` of the unclassified ones was put into billing by hand. */
function placedInBilling(data: FakeData, sessionId: string) {
  const session: Session = {
    ...data.sessions.find((each) => each.session_id === sessionId)!,
    project_id: BILLING,
  };
  data.sessions = data.sessions.map((each) => (each.session_id === sessionId ? session : each));
  data.projects = data.projects
    .filter((project) => project.id !== "")
    .map((project) =>
      project.id === BILLING ? { ...project, session_count: project.session_count + 1 } : project,
    );
  data.placed = { [BILLING]: [session] };
  data.projectChanges = [{ project_id: BILLING, merged: [], placed_by_hand: 1 }];
}

/** Opens the merge panel of the project at `path` and picks `choice` to merge in. */
async function pickMerge(path: string, choice: string) {
  const row = await chooseForProject(path, "和另一个项目合并");
  fireEvent.click(within(row).getByRole("button", { name: "选要合进来的项目" }));
  fireEvent.click(within(row).getByRole("menuitemradio", { name: choice }));
  return within(row).getByRole("alertdialog");
}

/** Merges once the confirmation has read what moves along. */
async function confirmMerge(confirm: HTMLElement) {
  const merge = within(confirm).getByRole("button", { name: "合并" });
  await waitFor(() => expect(merge).toHaveProperty("disabled", false));
  fireEvent.click(merge);
}

/** The row of the conversation named `name` in the list shown. */
async function conversationRow(name: string): Promise<HTMLElement> {
  const list = await screen.findByRole("list", { name: "对话" });
  const found = (await within(list).findByText(name)).closest("li");
  if (found === null) throw new Error(`${name} is in a row`);
  return found;
}

/** Opens the list of directories merged into the project at `path`. */
async function openMerged(path: string) {
  const projectRow = await settingsProjectRow(path);
  fireEvent.click(await within(projectRow).findByRole("button", { name: /个目录已合并$/ }));
  return within(projectRow).getByRole("list", { name: /^合进「.+」的目录$/ });
}

describe("merging projects", () => {
  it("merges another project in after saying it can be undone, and undoes it", async () => {
    const { api } = renderMerging(testData);
    const confirm = await pickMerge(storefront, `billing（${billing}）`);
    expect(confirm.getAttribute("aria-labelledby")).not.toBeNull();
    expect(within(confirm).getByText("把「billing」合进「storefront」？")).toBeTruthy();
    expect(confirm.textContent).toMatch(/「billing」的 1 个对话会显示在「storefront」里/);
    expect(confirm.textContent).toMatch(/可以撤销/);
    await confirmMerge(confirm);

    // billing is no longer listed on its own; storefront's row names both directories.
    const card = await settingsProjects();
    await waitFor(() => expect(within(card).queryByText("billing")).toBeNull());
    const paths = (await settingsProjectRow(storefront)).querySelector("code");
    expect(paths?.textContent).toBe(`${storefront}  ·  ${billing}`);
    const merged = await openMerged(storefront);
    expect(within(merged).getByText(`billing（${billing}）`)).toBeTruthy();

    // billing's conversation shows in storefront.
    leaveSettings();
    await openProject(/^storefront/);
    expect(await conversationRow("把发票导出改成按月分组")).toBeTruthy();

    const undo = await openMerged(storefront);
    fireEvent.click(
      within(undo).getByRole("button", { name: "取消合并「billing」（/Users/dev/work/billing）" }),
    );
    expect(await within(await settingsProjects()).findByText("billing")).toBeTruthy();
    // Nothing is left to undo, so the list closes with its toggle.
    expect(screen.queryByRole("button", { name: /个目录已合并$/ })).toBeNull();
    expect(screen.queryByText("合进「storefront」的目录")).toBeNull();
    expect(api.callsOf("mergeProject").map(([source, into]) => [source, into])).toEqual([
      [BILLING, "/Users/dev/work/storefront"],
    ]);
    expect(api.callsOf("unmergeProject").map(([source]) => source)).toEqual([BILLING]);
  });

  it("names a merged project as the user renamed it", async () => {
    renderMerging(testData);
    await chooseForProject(billing, "改名称和颜色");
    const form = screen.getByRole("form", { name: "改名称和颜色" });
    fireEvent.change(within(form).getByRole("textbox", { name: "名称" }), { target: { value: "账单" } });
    fireEvent.click(within(form).getByRole("button", { name: "保存" }));
    expect(await within(await settingsProjects()).findByText("账单")).toBeTruthy();

    const confirm = await pickMerge(storefront, `账单（${billing}）`);
    expect(within(confirm).getByText("把「账单」合进「storefront」？")).toBeTruthy();
    await confirmMerge(confirm);
    const merged = await openMerged(storefront);
    expect(within(merged).getByText(`账单（${billing}）`)).toBeTruthy();
  });

  it("names the projects that move along, and how undoing it leaves them", async () => {
    // A third project, handbook, already merged into billing.
    const [project] = testData.projects;
    const [session] = testData.sessions;
    if (project === undefined || session === undefined) throw new Error("the development data has both");
    const handbook = "/Users/dev/work/handbook";
    const { data, api: merges } = merging({
      ...testData,
      projects: [...testData.projects, { ...project, id: handbook, name: "handbook", session_count: 1 }],
      sessions: [...testData.sessions, { ...session, session_id: "h1", project_id: handbook, cwd: handbook }],
    });
    // The engine moves what was merged into billing along with it.
    const api = afterWrite(merges, "mergeProject", (merged, into) => {
      if (merged === BILLING) void merges.mergeProject(handbook, into);
    });
    renderApp(data, "zh", api);
    const first = await pickMerge(billing, "handbook（~/work/handbook）");
    // Nothing is merged into handbook, so nothing moves along with it.
    await waitFor(() =>
      expect(within(first).getByRole("button", { name: "合并" })).toHaveProperty("disabled", false),
    );
    expect(first.textContent).not.toMatch(/已合并的/);
    fireEvent.click(within(first).getByRole("button", { name: "合并" }));
    await waitFor(() => expect(screen.queryByText("handbook")).toBeNull());

    const confirm = await pickMerge(storefront, `billing（${billing}）`);
    expect(
      await within(confirm).findByText(
        "「billing」里已合并的「handbook」也会一起合进「storefront」。之后取消合并「billing」时，它们不会回到「billing」，要在「storefront」这一行分别取消合并，取消后它们各自单独列出。",
      ),
    ).toBeTruthy();
    await confirmMerge(confirm);

    const merged = await openMerged(storefront);
    await waitFor(() => expect(within(merged).getAllByRole("listitem")).toHaveLength(2));
    expect(within(merged).getByText(`billing（${billing}）`)).toBeTruthy();
    expect(within(merged).getByText("handbook（~/work/handbook）")).toBeTruthy();
  });

  it("waits for what moves along, leaving why it cannot be read to the sync's failure on the page", async () => {
    const sync = failedSync("no such table: idx.prompt_choice_alias");
    const { data, api } = merging({ ...testData, sync });
    vi.spyOn(api, "projectChanges").mockRejectedValue({
      kind: "store",
      reason: sync.reason.reason,
      retryable: true,
    });
    renderApp(data, "zh", api);
    const confirm = await pickMerge(storefront, `billing（${billing}）`);
    expect(await within(confirm).findByText("同步恢复后显示")).toBeTruthy();
    expect(within(confirm).queryByRole("button", { name: "重试" })).toBeNull();
    expect(within(confirm).getByRole("button", { name: "合并" })).toHaveProperty("disabled", true);
  });

  it("disables picking another project while the confirmed merge is on its way", async () => {
    const api = createFakeApi(testData, { mergeProject: () => new Promise(() => {}) });
    renderApp(testData, "zh", api);
    const confirm = await pickMerge(storefront, `billing（${billing}）`);
    await confirmMerge(confirm);
    // The confirm button keeps its label and waits busy, taking no second press.
    const confirming = within(confirm).getByRole("button", { name: "合并" });
    await waitFor(() => expect(confirming.getAttribute("aria-busy")).toBe("true"));

    const row = confirm.closest("li");
    if (row === null) throw new Error("the confirmation is in the project's row");
    const picker = within(row).getByRole("button", { name: `billing（${billing}）` });
    expect(picker).toHaveProperty("disabled", true);
    fireEvent.click(picker);
    expect(within(row).queryByRole("menu")).toBeNull();
    expect(within(row).getByRole("alertdialog").textContent).toMatch(/把「billing」合进「storefront」？/);
    expect(within(row).getByRole("button", { name: "合并" }).getAttribute("aria-busy")).toBe("true");
    expect(api.callsOf("mergeProject")).toHaveLength(1);
  });

  it("says why a merge failed and merges on a retry", async () => {
    const { data } = renderMerging({
      ...testData,
      writeFailure: { kind: "failed", message: "另一个 Catch 正在写入" },
    });
    const confirm = await pickMerge(storefront, `billing（${billing}）`);
    await confirmMerge(confirm);
    expect(sentenceText(await within(confirm).findByRole("alert"))).toBe("没能合并。请重试。");

    delete data.writeFailure;
    await confirmMerge(confirm);
    await waitFor(() =>
      expect(within(screen.getByRole("list", { name: "项目" })).queryByText("billing")).toBeNull(),
    );
  });
});

describe("projects with the same name", () => {
  /** The development data with /work/shop and /archive/shop, both named shop and most recently active. */
  function withShops(): FakeData {
    const [project] = testData.projects;
    const [session] = testData.sessions;
    if (project === undefined || session === undefined) throw new Error("the development data has both");
    const shops = ["/work/shop", "/archive/shop"];
    return {
      ...testData,
      // Most recently active, so the engine lists them first.
      projects: [
        ...shops.map((id) => ({ ...project, id, name: "shop", session_count: 1 })),
        ...testData.projects,
      ],
      sessions: [
        ...testData.sessions,
        ...shops.map((cwd, index) => ({
          ...session,
          session_id: `shop-${index}`,
          project_id: cwd,
          cwd,
          updated_at: (session.updated_at ?? 0) + 60_000 * (2 - index),
        })),
      ],
    };
  }

  it("tells them apart by their paths when merging and placing", async () => {
    const data = withShops();
    renderApp(data, "zh", createFakeApi(data));
    const confirm = await pickMerge("/work/shop", "shop（/archive/shop）");
    expect(within(confirm).getByText("把「shop」合进「shop」？")).toBeTruthy();
    // The paths are what tell the two apart, so a screen reader reads them with the question.
    const description = (confirm.getAttribute("aria-describedby") ?? "")
      .split(" ")
      .map((id) => document.getElementById(id)?.textContent ?? "");
    expect(description[0]).toBe("从 /archive/shop 合进 /work/shop");

    fireEvent.click(within(confirm).getByRole("button", { name: "取消" }));
    const card = await settingsProjects();
    fireEvent.click(within(card).getByRole("button", { name: "归到项目" }));
    const unclassified = await conversationRow("（没有文字输入）");
    fireEvent.click(within(unclassified).getByRole("button", { name: "归到项目" }));
    expect(within(unclassified).getByRole("menuitemradio", { name: "shop（/work/shop）" })).toBeTruthy();
    expect(within(unclassified).getByRole("menuitemradio", { name: "shop（/archive/shop）" })).toBeTruthy();
  });

  it("says which one the page, the project picker and hiding are about", async () => {
    const data = withShops();
    renderApp(data, "zh", createFakeApi(data));
    fireEvent.click(await within(rail()).findByTitle("/work/shop"));
    expect((await screen.findByRole("heading", { name: "shop（work）" })).title).toBe("/work/shop");
    fireEvent.click(screen.getByRole("button", { name: /^全部项目/ }));
    fireEvent.click(await screen.findByRole("button", { name: "所有项目" }));
    const picker = screen.getByRole("menu");
    expect(within(picker).getByRole("menuitemradio", { name: /^shop（work）/ })).toBeTruthy();
    expect(within(picker).getByRole("menuitemradio", { name: /^shop（archive）/ })).toBeTruthy();

    const projectRow = await chooseForProject("/work/shop", "不再显示这个项目");
    const confirm = within(projectRow).getByRole("alertdialog");
    expect(within(confirm).getByText("不再显示「shop」？")).toBeTruthy();
    const [first] = (confirm.getAttribute("aria-describedby") ?? "").split(" ");
    expect(document.getElementById(first ?? "")?.textContent).toBe("/work/shop");
  });

  it("lists hidden projects of the same name by their paths, and shows the one picked again", async () => {
    const shops = withShops();
    // Both shops are hidden.
    const isShop = (project: Project) => project.id.endsWith("/shop");
    const { api } = renderMerging({
      ...shops,
      projects: shops.projects.filter((project) => !isShop(project)),
      hiddenProjects: shops.projects.filter(isShop),
    });
    await settingsProjects();
    fireEvent.click(await screen.findByRole("button", { name: "已隐藏的项目（2）" }));
    const hidden = screen.getByRole("list", { name: "已隐藏的项目（2）" });
    expect(within(hidden).getByText("/work/shop")).toBeTruthy();
    expect(within(hidden).getByText("/archive/shop")).toBeTruthy();
    fireEvent.click(within(hidden).getByRole("button", { name: "重新显示「shop」（/archive/shop）" }));

    expect(await settingsProjectRow("/archive/shop")).toBeTruthy();
    expect(await screen.findByRole("button", { name: "已隐藏的项目（1）" })).toBeTruthy();
    expect(api.callsOf("changeProject").map(([id, changes]) => [id, changes])).toEqual([
      ["/archive/shop", [{ kind: "hidden", value: false }]],
    ]);
  });

  it("lists merged projects of the same name by their paths, and unmerges the one picked", async () => {
    const { api } = renderMerging(withShops());
    for (const shop of ["/work/shop", "/archive/shop"]) {
      await confirmMerge(await pickMerge(storefront, `shop（${shop}）`));
      await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    }

    const merged = await openMerged(storefront);
    await waitFor(() => expect(within(merged).getAllByRole("listitem")).toHaveLength(2));
    expect(within(merged).getByText("shop（/archive/shop）")).toBeTruthy();
    expect(within(merged).getByText("shop（/work/shop）")).toBeTruthy();
    fireEvent.click(within(merged).getByRole("button", { name: "取消合并「shop」（/archive/shop）" }));

    expect(await settingsProjectRow("/archive/shop")).toBeTruthy();
    await waitFor(() => expect(within(merged).getAllByRole("listitem")).toHaveLength(1));
    expect(within(merged).getByText("shop（/work/shop）")).toBeTruthy();
    expect(api.callsOf("unmergeProject").map(([source]) => source)).toEqual(["/archive/shop"]);
  });
});

describe("placing conversations", () => {
  it("puts an unclassified conversation into a project, and moves it back", async () => {
    const { data, api } = placing(testData);
    renderApp(data, "zh", api);
    const card = await settingsProjects();
    expect(await within(card).findByText(/^1 个对话没有项目目录/)).toBeTruthy();
    fireEvent.click(within(card).getByRole("button", { name: "归到项目" }));
    expect(
      await screen.findByText(
        "选一个项目，对话就归进去；归错了，在那个项目这一行点「对话是你归进来的」移回。",
      ),
    ).toBeTruthy();
    const unclassified = await conversationRow("（没有文字输入）");
    fireEvent.click(within(unclassified).getByRole("button", { name: "归到项目" }));
    fireEvent.click(within(unclassified).getByRole("menuitemradio", { name: `billing（${billing}）` }));

    // It was the only unclassified conversation; billing now says one is there by hand.
    expect(await within(card).findByText("没有未归类的对话")).toBeTruthy();
    const billingRow = await settingsProjectRow(billing);
    fireEvent.click(await within(billingRow).findByRole("button", { name: "1 个对话是你归进来的" }));
    const placed = await within(billingRow).findByRole("list", { name: "你归进「billing」的对话" });
    // Only what the user put there by hand is listed, so only it can go back.
    expect(within(placed).getAllByRole("listitem")).toHaveLength(1);
    expect(within(placed).getByText("（没有文字输入）")).toBeTruthy();
    fireEvent.click(within(placed).getByRole("button", { name: "移回未归类" }));
    expect(await within(card).findByText(/^1 个对话没有项目目录/)).toBeTruthy();
    expect(screen.queryByText("你归进「billing」的对话")).toBeNull();

    // Placing it again opens neither list by itself.
    fireEvent.click(within(card).getByRole("button", { name: "归到项目" }));
    const again = await conversationRow("（没有文字输入）");
    fireEvent.click(within(again).getByRole("button", { name: "归到项目" }));
    fireEvent.click(within(again).getByRole("menuitemradio", { name: `billing（${billing}）` }));
    const toggle = await within(billingRow).findByRole("button", { name: "1 个对话是你归进来的" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText("你归进「billing」的对话")).toBeNull();
    expect(api.callsOf("placeSession").map(([agent, id, projectId]) => [agent, id, projectId])).toEqual([
      ["claude-code", "s4", BILLING],
      ["claude-code", "s4", null],
      ["claude-code", "s4", BILLING],
    ]);
  });

  it("reads what every project can undo at once, and its placed conversations only when asked", async () => {
    const data: FakeData = { ...testData };
    placedInBilling(data, "s4");
    const api = createFakeApi(data);
    const projectChanges = vi.spyOn(api, "projectChanges");
    const placedSessions = vi.spyOn(api, "placedSessions");
    renderApp(data, "zh", api);
    const billingRow = await settingsProjectRow(billing);
    const toggle = await within(billingRow).findByRole("button", { name: /个对话是你归进来的$/ });
    expect(projectChanges).toHaveBeenCalledTimes(1);
    expect(placedSessions).not.toHaveBeenCalled();

    fireEvent.click(toggle);
    expect(await within(billingRow).findByRole("list", { name: "你归进「billing」的对话" })).toBeTruthy();
    expect(placedSessions.mock.calls).toEqual([["/Users/dev/work/billing"]]);
  });

  it("says why a conversation could not be put into a project, and puts it there on a retry", async () => {
    const { data, api } = placing({
      ...testData,
      writeFailure: { kind: "failed", message: "另一个 Catch 正在写入" },
    });
    renderApp(data, "zh", api);
    const card = await settingsProjects();
    fireEvent.click(await within(card).findByRole("button", { name: "归到项目" }));
    const unclassified = await conversationRow("（没有文字输入）");
    fireEvent.click(within(unclassified).getByRole("button", { name: "归到项目" }));
    fireEvent.click(within(unclassified).getByRole("menuitemradio", { name: `billing（${billing}）` }));
    expect((await within(unclassified).findByRole("alert")).textContent).toMatch(/^没能归入。请重试。/);

    delete data.writeFailure;
    fireEvent.click(within(unclassified).getByRole("button", { name: "重试" }));
    expect(await within(card).findByText("没有未归类的对话")).toBeTruthy();
  });
});
