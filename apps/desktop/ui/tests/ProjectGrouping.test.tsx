import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { pendingProjectId, type Project, type Session } from "../src/api";
import { testData } from "./fixture";
import { rail, renderApp } from "./renderApp";
import { afterWrite } from "./support/engine-answers";
import { createFakeApi, type FakeData } from "./support/fakeApi";

afterEach(() => {
  cleanup();
  localStorage.clear();
});

// storefront's repository is in Downloads; its conversations ran in Git worktrees of it elsewhere.
const root = `${testData.home}/Downloads/storefront`;
const storefront: Project = { ...testData.projects[0]!, id: root };
const dirs = ["8470", "a539", "9a79"];

/**
 * The conversations the engine could not place yet, as it lists them: the first two wait for
 * macOS to let Catch read the repository's Git metadata, the third has none to read.
 */
const sessions: Session[] = testData.sessions.slice(0, 3).map((session, index) => {
  const cwd = `${testData.home}/worktrees/${dirs[index]}/storefront`;
  return {
    ...session,
    cwd,
    project_id: pendingProjectId,
    grouping_issue:
      index === 2
        ? { reason: "missing_metadata", path: cwd }
        : { reason: "access_required", path: `${root}/.git/worktrees/${dirs[index]}` },
  };
});

/** The pending group as the engine lists it, holding `held`. */
function pendingGroup(held: Session[]): Project {
  return {
    ...storefront,
    id: pendingProjectId,
    name: "",
    color: null,
    purpose: null,
    session_count: held.length,
    agents: [...new Set(held.map((session) => session.agent))].sort(),
  };
}

/** Every conversation still waits; macOS answered `state` for Downloads (ADR-0011). */
function pending(state: "not_requested" | "denied" = "not_requested"): FakeData {
  return {
    ...testData,
    projects: [pendingGroup(sessions)],
    sessions,
    artifacts: (testData.artifacts ?? [])
      .filter((artifact) => sessions.some((session) => session.session_id === artifact.session_id))
      .map((artifact) => ({ ...artifact, project_id: pendingProjectId })),
    folderAccess: [{ folder: "downloads", state, project_ids: [pendingProjectId] }],
  };
}

/**
 * The fake over `data`, where macOS allows Downloads once Catch asks: as the engine then answers,
 * the two conversations whose Git metadata it can now read join storefront, the third still waits.
 */
function allowing(data: FakeData) {
  return afterWrite(createFakeApi(data), "requestFolderAccess", () => {
    const placed = (session: Session) => session.grouping_issue?.reason === "access_required";
    data.sessions = data.sessions.map((session) =>
      placed(session) ? { ...session, project_id: root, grouping_issue: undefined } : session,
    );
    const held = data.sessions.filter((session) => session.project_id === root);
    data.projects = [
      {
        ...storefront,
        session_count: held.length,
        agents: [...new Set(held.map((each) => each.agent))].sort(),
      },
      pendingGroup(data.sessions.filter((session) => session.project_id === pendingProjectId)),
    ];
    data.artifacts = (data.artifacts ?? []).map((artifact) =>
      held.some((session) => session.session_id === artifact.session_id)
        ? { ...artifact, project_id: root }
        : artifact,
    );
    data.folderAccess = [{ folder: "downloads", state: "allowed", project_ids: [root] }];
  });
}

it("keeps pending conversations readable without counting projects and regroups after deliberate consent", async () => {
  const data = pending();
  const api = allowing(data);
  const request = vi.spyOn(api, "requestFolderAccess");
  renderApp(data, "zh", api);
  expect(await screen.findByText("0 个项目 · 3 个对话")).toBeTruthy();
  expect(await within(rail()).findByRole("button", { name: "待确认归属（3）" })).toBeTruthy();
  expect(screen.getByText("登录页在 Safari 上白屏，帮我查一下原因。")).toBeTruthy();
  expect(request).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "允许访问下载" }));
  await waitFor(() => expect(request).toHaveBeenCalledWith("downloads"));
  expect(await screen.findByText("1 个项目 · 3 个对话")).toBeTruthy();
  expect(await within(rail()).findByRole("button", { name: "storefront" })).toBeTruthy();
  expect(await within(rail()).findByRole("button", { name: "待确认归属（1）" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "允许访问下载" })).toBeNull();
  fireEvent.click(within(rail()).getByRole("button", { name: "待确认归属（1）" }));
  expect(await screen.findByText(/这些对话的项目身份尚未确认/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "复制上下文" })).toBeNull();
});

it("offers System Settings after refusal and never requests permission again from the notice", async () => {
  const data = pending("denied");
  const api = createFakeApi(data);
  const request = vi.spyOn(api, "requestFolderAccess");
  const settings = vi.spyOn(api, "openPrivacySettings");
  renderApp(data, "zh", api);
  expect(await screen.findByText(/macOS 未允许访问「下载」/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "允许访问下载" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "打开系统设置" }));
  await waitFor(() => expect(settings).toHaveBeenCalledOnce());
  expect(request).not.toHaveBeenCalled();
});

it("keeps pending prompts available without counting the pending group as a project", async () => {
  const data = pending();
  const session = data.sessions[0]!;
  data.myPrompts = {
    prompts: [
      {
        agent: session.agent,
        session_id: session.session_id,
        project_id: session.project_id,
        record_id: "1/0",
        sentence: "pending",
        text: session.first_prompt!,
        at: session.updated_at,
        common: false,
      },
    ],
    common: [],
  };
  renderApp(data, "zh", createFakeApi(data));
  fireEvent.click(within(rail()).getByRole("button", { name: "我的提示词" }));
  const total = await screen.findByText(/^共 1 条/);
  expect(total.textContent).toBe("共 1 条");
  expect(screen.getByText(session.first_prompt!)).toBeTruthy();
});
