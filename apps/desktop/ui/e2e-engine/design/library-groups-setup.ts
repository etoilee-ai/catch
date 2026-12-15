import { mkdir, rename } from "node:fs/promises";
import { basename, join } from "node:path";
import { expect } from "@playwright/test";
import type { Project, SessionPage } from "../../src/api";
import type { DevServerClient } from "../dev-server";
import { codexFiles, codexSessions } from "./sample.ts";

/** Apply ordinary edits and a source archive move to the design's recorded conversations. */
export async function prepareLibraryGroups(server: DevServerClient) {
  const home = await server.homeDir();
  const projects = (await server.call("listProjects")) as Project[];
  const active = projects.find((project) => project.name === "catch")!;
  const other = projects.find((project) => project.name === "catch-playground")!;
  const hidden = projects.find((project) => project.name === "research")!;
  const workspace = join(home, "examples", "library", "work");
  const archived = join(home, "archived");
  for (const path of [workspace, archived]) await mkdir(path, { recursive: true });
  for (const [sessionId, projectId] of [
    [codexSessions.nginx, workspace],
    [codexSessions.timezone, archived],
  ]) {
    await server.call("placeSession", { agent: "codex", sessionId, projectId });
  }
  const archive = join(home, ".codex", "archived_sessions");
  await mkdir(archive, { recursive: true });
  await rename(join(home, codexFiles.timezone), join(archive, basename(codexFiles.timezone)));
  await server.call("retrySync");
  await expect
    .poll(async () => {
      const page = (await server.call("listSessions", {
        projectId: archived,
        agent: null,
        archived: true,
        limit: 100,
      })) as SessionPage;
      return page.sessions.some(
        (session) => session.session_id === codexSessions.timezone && session.archived,
      );
    })
    .toBe(true);
  await server.call("changeProject", { projectId: hidden.id, changes: [{ kind: "hidden", value: true }] });
  // Wait for the new destinations to be published before pausing generation.
  for (const [sessionId, projectId] of [
    [codexSessions.nginx, workspace],
    [codexSessions.timezone, archived],
  ]) {
    await expect
      .poll(async () => {
        const [owner] = (await server.call("libraryConversation", { agent: "codex", sessionId })) as [
          string,
          string,
        ];
        return owner;
      })
      .toBe(projectId);
  }
  await server.call("setMarkdownGeneration", { enabled: false });
  await server.call("changeProject", { projectId: other.id, changes: [{ kind: "name", value: "catch" }] });
  return { home, active: active.id, other: other.id, hidden: hidden.id, workspace, archived };
}
