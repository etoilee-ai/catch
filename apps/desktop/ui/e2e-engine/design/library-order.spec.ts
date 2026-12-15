import type { LibraryFolders } from "../../src/api";
import { appendFile } from "node:fs/promises";
import { join } from "node:path";
import type { Locator } from "@playwright/test";
import type { Api } from "../../src/api/api";
import { call, expect, startOver, test } from "./test";
import { settled } from "../support/settle";

async function filenames(rows: Locator) {
  return Promise.all((await rows.all()).map((row) => row.getAttribute("aria-label")));
}

test("keeps project and global library files in project-list order despite handwritten edits", async ({
  page,
}) => {
  await startOver({ start: "markdown-library" });
  const projects = (await call("listProjects")) as Awaited<ReturnType<Api["listProjects"]>>;
  const project = projects.find((item) => item.name === "research")!;
  const { sessions } = (await call("listSessions", {
    projectId: project.id,
    agent: null,
    archived: false,
    limit: 100,
  })) as Awaited<ReturnType<Api["listSessions"]>>;
  const paths = await Promise.all(
    sessions.map(async (session) => {
      const [, path] = (await call("libraryConversation", {
        agent: session.agent,
        sessionId: session.session_id,
      })) as [string, string];
      return path;
    }),
  );
  const expected = paths.map((path) => path.split("/")[1]!);
  expect(expected.length).toBeGreaterThan(1);
  expect(expected).not.toEqual([...expected].sort());
  await page.goto("/");
  await page
    .getByRole("navigation", { name: "页面" })
    .getByRole("button", { name: "research", exact: true })
    .click();
  await expect(page.locator(".tree-conversation-name")).toHaveText(
    sessions.map((session) => session.source_title ?? session.first_prompt!),
  );
  await settled(page);
  await page.getByRole("button", { name: "阅读会话库" }).click();
  await expect.poll(() => filenames(page.locator(".library-leaf"))).toEqual(expected);

  await call("setMarkdownGeneration", { enabled: false });
  const root = (await call("markdownLibrary")) as string;
  const annotation = "External annotation for ordering.";
  await appendFile(join(root, paths.at(-1)!), "\n\n" + annotation + "\n");
  await expect.poll(() => call("libraryDocuments", { folder: paths[0]!.split("/")[0] })).toEqual(expected);
  await page.getByRole("button", { name: expected.at(-1)!, exact: true }).click();
  await expect(page.locator(".library-prose").getByText(annotation)).toBeVisible();
  await expect.poll(() => filenames(page.locator(".library-leaf"))).toEqual(expected);

  await page.getByRole("button", { name: "← 返回 research" }).click();
  await settled(page);
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await page.getByRole("button", { name: "会话复用", exact: true }).click();
  await settled(page);
  await page.getByRole("button", { name: "阅读会话库", exact: true }).click();
  const { folders } = (await call("libraryFolders", { project: null })) as LibraryFolders;
  expect(folders.length).toBeGreaterThan(1);
  await expect(page.locator(".library-tree button[aria-expanded]")).toHaveCount(folders.length);
  const heading = page.locator(".library-tree").getByRole("button", { name: "research", exact: true });
  if ((await heading.getAttribute("aria-expanded")) === "false") await heading.click();
  await expect.poll(() => filenames(heading.locator("..").locator(".library-leaf"))).toEqual(expected);
});
