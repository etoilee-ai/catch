import { afterEach, expect, it } from "vitest";
import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { testData } from "./fixture";
import { renderApp } from "./renderApp";
import { createFakeApi } from "./support/fakeApi";

afterEach(cleanup);

it("uses the same disambiguated project names as the rail", async () => {
  const projects = [
    { ...testData.projects[0]!, id: "/work/one/origin", name: "origin" },
    { ...testData.projects[0]!, id: "/work/two/origin", name: "origin" },
  ];
  const data = { ...testData, projects };
  const api = createFakeApi(data, {
    markdownLibrary: async () => "/library",
    libraryFolders: async () => ({
      files: {},
      folders: projects.map((project, i) => ({
        path: `origin - ${i === 0 ? "aaaaaaaaaaaa" : "bbbbbbbbbbbb"}`,
        project_id: project.id,
      })),
      projects: projects.map((summary) => ({ summary, state: "current" })),
      initial: null,
    }),
  });
  renderApp(data, "zh", api, "projects");
  const rail = screen.getByRole("navigation", { name: "页面" });
  await within(rail).findByRole("button", { name: "origin（one）" });
  fireEvent.click(await screen.findByRole("button", { name: "阅读会话库" }));
  const tree = document.querySelector<HTMLElement>(".library-tree")!;
  expect(await within(tree).findByRole("button", { name: "origin（one）" })).toBeTruthy();
  expect(within(tree).getByRole("button", { name: "origin（two）" })).toBeTruthy();
});

it("shows current projects individually and keeps hidden and archived groups reachable", async () => {
  const home = testData.home;
  const summaries = [
    { ...testData.projects[0]!, id: "/work/active", name: "Renamed project" },
    { ...testData.projects[0]!, id: `${home}/examples/one/work`, name: "work" },
    { ...testData.projects[0]!, id: "", name: "" },
    { ...testData.projects[0]!, id: "/work/hidden", name: "Hidden project" },
    { ...testData.projects[0]!, id: "/work/archived", name: "Archived project" },
  ];
  const paths = ["old-folder", "work-folder", "Unclassified", "hidden-folder", "archived-folder"];
  const listing: Awaited<ReturnType<import("../src/api").Api["libraryFolders"]>> = {
    files: {},
    folders: summaries.map((summary, i) => ({ path: paths[i]!, project_id: summary.id })),
    projects: summaries.map((summary, i) => ({
      summary,
      state: i === 3 ? "hidden" : i === 4 ? "archived" : "current",
    })),
    initial: null,
  };
  const api = createFakeApi(testData, {
    markdownLibrary: async () => "/library",
    libraryFolders: async () => listing,
    libraryDocuments: async (folder) => [folder + ".md"],
    libraryBody: async (path) => "Text of " + path,
  });
  renderApp(testData, "zh", api, "projects");
  fireEvent.click(await screen.findByRole("button", { name: "阅读会话库" }));
  const tree = document.querySelector<HTMLElement>(".library-tree")!;
  await within(tree).findByRole("button", { name: "Renamed project" });
  expect(
    within(tree)
      .getAllByRole("button")
      .map((button) => button.textContent?.replace(/[▸▾]/gu, "").trim()),
  ).toEqual(["Renamed project", "work", "未归类", "已隐藏项目", "仅归档项目"]);
  for (const [group, folder] of [
    ["已隐藏项目", "Hidden project"],
    ["仅归档项目", "Archived project"],
  ]) {
    fireEvent.click(within(tree).getByRole("button", { name: group! }));
    expect(await within(tree).findByRole("button", { name: folder! })).toBeTruthy();
    fireEvent.click(within(tree).getByRole("button", { name: group! }));
    expect(within(tree).queryByRole("button", { name: folder! })).toBeNull();
  }
  // A global filename filter searches collapsed groups, including historical files.
  fireEvent.change(screen.getByRole("textbox", { name: "筛选标题或文件名" }), {
    target: { value: "hidden-folder.md" },
  });
  const file = await within(tree).findByRole("button", { name: "hidden-folder.md" });
  expect(within(tree).queryByRole("button", { name: "Archived project" })).toBeNull();
  fireEvent.click(file);
  await screen.findByText("Text of hidden-folder/hidden-folder.md");
  fireEvent.keyDown(screen.getByRole("textbox", { name: "筛选标题或文件名" }), { key: "Escape" });
  fireEvent.click(within(tree).getByRole("button", { name: "已隐藏项目" }));
  expect(within(tree).queryByRole("button", { name: "Hidden project" })).toBeNull();
  expect(screen.getByText("Text of hidden-folder/hidden-folder.md")).toBeTruthy();
});

it("keeps today's project files expanded and never fetches unfiltered names in daily scope", async () => {
  const project = { ...testData.projects[0]!, id: `${testData.home}/examples/daily/work`, name: "work" };
  const data = {
    ...testData,
    projects: [project],
    projectActivity: [
      {
        project_id: project.id,
        agents: [{ agent: "claude-code", by_span: [1], conversations: 1, in_spans: 1 }],
      },
    ],
  };
  const api = createFakeApi(data, {
    markdownLibrary: async () => "/library",
    libraryFolders: async () => ({
      files: {},
      folders: [{ path: "saved-work", project_id: project.id }],
      projects: [{ summary: project, state: "current" }],
      initial: null,
    }),
    libraryToday: async () => [["saved-work", ["today.md"]]],
    libraryDocuments: async () => ["today.md", "old.md"],
  });
  renderApp(data, "zh", api, "home");
  fireEvent.click(await screen.findByRole("button", { name: "阅读今天的对话" }));
  const tree = document.querySelector<HTMLElement>(".library-tree")!;
  expect(await within(tree).findByRole("button", { name: "today.md" })).toBeTruthy();
  expect(within(tree).getByRole("button", { name: "work" }).getAttribute("aria-expanded")).toBe("true");
  expect(within(tree).queryByRole("button", { name: "old.md" })).toBeNull();
  expect(api.callsOf("libraryDocuments")).toHaveLength(0);
  fireEvent.click(screen.getByRole("button", { name: "查看全部会话" }));
  const folder = await within(tree).findByRole("button", { name: "work" });
  if (folder.getAttribute("aria-expanded") === "false") fireEvent.click(folder);
  expect(await within(tree).findByRole("button", { name: "old.md" })).toBeTruthy();
});
