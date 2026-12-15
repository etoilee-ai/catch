import { expect, test, startOver, call, designPort } from "./test";
import { devServerClient } from "../dev-server";
import { prepareLibraryGroups } from "./library-groups-setup";
import { settled } from "../support/settle";
import type { LibraryFolders, Project } from "../../src/api";

// Exercise the same recorded data as the comparison screenshots, including paused generation.
test("matches project navigation and keeps hidden and archived files readable", async ({ page }) => {
  await startOver({ start: "markdown-library" });
  const ids = await prepareLibraryGroups(devServerClient(designPort));
  const projects = (await call("listProjects")) as Project[];
  await page.goto("/");
  const rail = page.getByRole("navigation", { name: "页面" });
  await expect(rail.getByRole("button", { name: /^catch（/ })).toHaveCount(2);
  await expect(rail.getByRole("button", { name: "work", exact: true })).toBeVisible();
  const projectLabels = await rail.locator(".rail-projects > li > button[title]").allTextContents();
  expect(projectLabels.filter((label) => label.startsWith("catch（")).length).toBe(2);
  await rail.getByRole("button", { name: "全部项目", exact: true }).click();
  await settled(page);
  await page.getByRole("button", { name: "阅读会话库" }).click();
  const tree = page.locator(".library-tree");
  const expected = projectLabels.filter((label) => label !== "未归类");
  await expect(
    tree
      .locator(":scope > .library-folder > button")
      .filter({ hasNotText: "未归类" })
      .locator(".library-row-label"),
  ).toHaveText(expected);
  const listing = (await call("libraryFolders", { project: null })) as LibraryFolders;
  expect(listing.projects.filter((p) => p.state === "current").map((p) => p.summary)).toEqual(projects);
  expect(listing.projects.find((p) => p.summary.id === ids.hidden)?.state).toBe("hidden");
  expect(listing.projects.find((p) => p.summary.id === ids.archived)?.state).toBe("archived");
  for (const [name, projectId] of [
    ["已隐藏项目", ids.hidden],
    ["仅归档项目", ids.archived],
  ]) {
    const group = tree.getByRole("group", { name, exact: true });
    const toggle = group.locator(":scope > button");
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await toggle.click();
    const folder = listing.folders.find((entry) => entry.project_id === projectId)!;
    await group.locator(".library-folder > button").first().click();
    const files = (await call("libraryDocuments", { folder: folder.path })) as string[];
    await expect(group.locator(".library-leaf")).toHaveCount(files.length);
    await group.locator(".library-leaf").first().click();
    await expect(page.locator(".library-prose")).not.toBeEmpty();
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(page.locator(".library-prose")).not.toBeEmpty();
  }
  // Clearing a global search keeps the historical selection and reading position.
  const archivedFolder = listing.folders.find((folder) => folder.project_id === ids.archived)!;
  const [archivedFile] = (await call("libraryDocuments", { folder: archivedFolder.path })) as string[];
  const filter = page.getByRole("textbox", { name: "筛选标题或文件名" });
  await filter.fill(archivedFile!);
  await expect(tree.getByRole("button", { name: archivedFile!, exact: true })).toBeVisible();
  await settled(page);
  await tree.getByRole("button", { name: archivedFile!, exact: true }).press("Home");
  await expect(tree.getByRole("button", { name: "仅归档项目", exact: true })).toBeFocused();
  await tree.getByRole("button", { name: archivedFile!, exact: true }).click();
  await filter.press("Escape");
  await expect(tree.getByRole("button", { name: archivedFile!, exact: true })).toHaveAttribute(
    "aria-current",
    "true",
  );
  await expect(page.locator(".library-prose")).not.toBeEmpty();
});
