import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { AgentSkills, LibraryFolders, SkillState } from "../src/api";
import { testData } from "./fixture";
import { openLibrarySettings, renderApp } from "./renderApp";
import { afterWrite } from "./support/engine-answers";
import { createFakeApi, type FakeData } from "./support/fakeApi";
import { expectTechnicalDetails } from "./support/technicalDetails";

afterEach(cleanup);

const claude = "/Users/dev/.claude/skills/catch-dev";
const codex = "/Users/dev/.codex/skills/catch-dev";

/** A state the engine answers with nothing more than its kind. */
type Plain = Exclude<SkillState["kind"], "unreadable">;

/** The channel name selects each agent’s Skill folder. */
function carrying(
  claudeState: Plain | SkillState,
  codexState: Plain | SkillState,
): FakeData & {
  agentSkills: AgentSkills;
} {
  return {
    ...testData,
    agentSkills: {
      command: "catch-dev",
      library: "/Users/me/Catch Sessions",
      agents: [
        { agent: "claude-code", folder: claude, state: stated(claudeState) },
        { agent: "codex", folder: codex, state: stated(codexState) },
      ],
    },
  };
}

function stated(state: Plain | SkillState): SkillState {
  return typeof state === "string" ? { kind: state } : state;
}

/** The engine's next answer for the agent at `index` once a write to its Skill has run. */
function settingState(data: { agentSkills: AgentSkills }, index: number, state: Plain) {
  data.agentSkills = {
    ...data.agentSkills,
    agents: data.agentSkills.agents.map((skill, at) =>
      at === index ? { ...skill, state: { kind: state } } : skill,
    ),
  };
}

function project(id: string, name: string, last_activity: number) {
  return {
    summary: { id, name, last_activity, session_count: 1, agents: [], purpose: null, color: null },
    state: "current" as const,
  };
}

function exampleApi(
  data: FakeData,
  listing: LibraryFolders = {
    projects: [project("/src/catch", "Catch V1", 1)],
    folders: [{ project_id: "/src/catch", path: "Catch - abc" }],
    files: {},
    initial: null,
  },
) {
  const api = createFakeApi(data);
  api.libraryFolders = async () => listing;
  return api;
}

describe("conversation reuse", () => {
  it("keeps examples available without a library and hides unavailable copy and terminal actions", async () => {
    renderApp(testData, "zh", createFakeApi(testData));
    openLibrarySettings();
    expect(await screen.findByRole("region", { name: "Markdown 会话库" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "查看使用示例" }));
    expect(screen.getByText("让 Agent 查阅历史")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^复制提问/ })).toBeNull();
    expect(screen.queryByText(/PATH|终端命令/)).toBeNull();
  });

  it("copies a prompt with the actual library path without installing a Skill or touching PATH", async () => {
    const data = carrying("absent", "absent");
    data.clipboard = [];
    const api = exampleApi(data);
    const root = "/Users/me/Two Words/Catch Sessions (2)";
    data.agentSkills.library = root;
    api.markdownLibrary = async () => root;
    renderApp(data, "zh", api);
    openLibrarySettings();
    const toggle = await screen.findByRole("button", { name: "查看使用示例" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    const examples = within(screen.getByRole("region", { name: "使用示例" }));
    expect(screen.getByRole("button", { name: "阅读会话库" }).textContent).toBe("阅读会话库");
    const prompts = [
      "查阅我在「Catch V1」项目中的历史会话，总结我的工作习惯、偏好和反复强调的要求。",
      "回顾「Catch V1」项目最近的工作，告诉我目前进展如何，还有哪些事情没有完成。",
      "总结「Catch V1」项目中做过的重要决策，以及当时为什么这样选择。",
    ];
    const buttons = await examples.findAllByRole("button", { name: /^复制提问/ });
    expect(examples.queryByRole("combobox")).toBeNull();
    expect(buttons.map((button) => button.getAttribute("aria-label"))).toEqual([
      "复制提问「了解我的偏好」",
      "复制提问「接续之前的工作」",
      "复制提问「回顾关键决策」",
    ]);
    for (const [index, prompt] of prompts.entries()) {
      expect(examples.getByText(prompt)).toBeTruthy();
      const button = buttons[index];
      if (!button) throw new Error("missing prompt button");
      fireEvent.click(button);
      await waitFor(() => expect(button.textContent).toBe("已复制"));
      expect(examples.getAllByRole("button").filter((item) => item.textContent === "已复制")).toEqual([
        button,
      ]);
      expect(data.clipboard[index]?.split("\n\n")[0]).toBe(prompt);
      expect(data.clipboard[index]).toContain(JSON.stringify(root));
      expect(data.clipboard[index]).toContain('"Catch - abc"');
      expect(data.clipboard[index]).not.toContain("/src/catch");
      expect(data.clipboard[index]).toMatch(/符号链接.*阅读 AGENTS\.md/);
    }
    expect(data.clipboard).toHaveLength(3);
    expect(screen.queryByText(/终端命令|PATH/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "收起使用示例" }));
    expect(screen.queryByRole("region", { name: "使用示例" })).toBeNull();
    expect(api.callsOf("installAgentSkill")).toEqual([]);
    expect(api.callsOf("addTerminalCommand")).toEqual([]);
  });

  it("scopes all three prompts by project id, including renamed folders and duplicate names", async () => {
    const data = carrying("absent", "absent");
    data.clipboard = [];
    const listing: LibraryFolders = {
      projects: [
        project("/empty", "Not exported", 6),
        { ...project("/hidden", "Private", 5), state: "hidden" },
        project("/new/App", "App", 4),
        project("/other", "Other", 3),
        project("/old/App", "App", 2),
      ],
      folders: [
        { project_id: "/old/App", path: "Old name - 1" },
        { project_id: "/hidden", path: "Private - 2" },
        { project_id: "/new/App", path: "App - 3" },
        { project_id: "/other", path: "Other - 4" },
        { project_id: "/old/App", path: "App - 1" },
      ],
      files: {},
      initial: null,
    };
    const api = exampleApi(data, listing);
    const reads = vi.spyOn(api, "libraryFolders");
    renderApp(data, "zh", api);
    openLibrarySettings();
    fireEvent.click(await screen.findByRole("button", { name: "查看使用示例" }));
    const picker = await screen.findByRole("combobox", { name: "选择项目" });
    expect((picker as HTMLSelectElement).value).toBe("/new/App");
    expect(
      within(picker)
        .getAllByRole("option")
        .map((o) => o.textContent),
    ).toEqual(["App（new）", "Other", "App（old）"]);
    expect(screen.getAllByText(/「App」项目/)).toHaveLength(3);
    fireEvent.change(picker, { target: { value: "/other" } });
    expect(screen.getAllByText(/「Other」项目/)).toHaveLength(3);
    fireEvent.change(picker, { target: { value: "/old/App" } });
    const copy = screen.getByRole("button", { name: /复制提问「了解我的偏好」/ });
    reads.mockResolvedValueOnce({
      ...listing,
      folders: listing.folders.filter((f) => f.project_id === "/old/App"),
    });
    fireEvent.click(copy);
    await waitFor(() => expect(data.clipboard).toHaveLength(1));
    expect(reads.mock.calls).toEqual([[null], ["/old/App"]]);
    expect(within(picker).getAllByRole("option")).toHaveLength(3);
    expect(data.clipboard[0]).toContain('"Old name - 1"');
    expect(data.clipboard[0]).toContain('"App - 1"');
    expect(data.clipboard[0]).not.toMatch(/App - 3|Other|Private|\/old/);
    reads.mockResolvedValueOnce({ ...listing, folders: [] }).mockResolvedValueOnce({
      ...listing,
      folders: listing.folders.filter((f) => f.project_id !== "/old/App"),
    });
    fireEvent.click(copy);
    expect(await screen.findByText(/项目或会话库已变更/)).toBeTruthy();
    expect(reads.mock.calls.slice(2)).toEqual([["/old/App"], [null]]);
    expect(within(picker).getAllByRole("option")).toHaveLength(2);
    expect(data.clipboard).toHaveLength(1);
  });

  it("explains a failed project check and lets the user reload before copying", async () => {
    const data = carrying("absent", "absent");
    data.clipboard = [];
    const api = exampleApi(data);
    renderApp(data, "zh", api);
    openLibrarySettings();
    fireEvent.click(await screen.findByRole("button", { name: "查看使用示例" }));
    const examples = screen.getByRole("region", { name: "使用示例" });
    const copy = () => within(examples).findByRole("button", { name: /复制提问「了解我的偏好」/ });
    const button = await copy();
    const message = "Permission denied (os error 13)";
    const reads = vi
      .spyOn(api, "libraryFolders")
      .mockRejectedValueOnce({ kind: "failed", message, retryable: true });
    fireEvent.click(button);
    expect(await within(examples).findByText(/无法读取项目目录/)).toBeTruthy();
    expectTechnicalDetails(message, examples);
    expect(within(examples).queryByText(/未能复制/)).toBeNull();
    expect(within(examples).queryByRole("button", { name: /^复制提问/ })).toBeNull();
    fireEvent.click(within(examples).getByRole("button", { name: "重试" }));
    const recovered = await copy();
    expect(data.clipboard).toHaveLength(0);
    fireEvent.click(recovered);
    await waitFor(() => expect(data.clipboard).toHaveLength(1));
    expect(reads.mock.calls).toEqual([["/src/catch"], [null], ["/src/catch"]]);
  });

  it("never offers to copy a whole-library prompt when no project has Markdown", async () => {
    const data = carrying("absent", "absent");
    renderApp(data, "zh", createFakeApi(data));
    openLibrarySettings();
    fireEvent.click(await screen.findByRole("button", { name: "查看使用示例" }));
    expect(await screen.findByText(/还没有可供查阅的项目/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^复制提问/ })).toBeNull();
  });

  it("keeps copy locked across closing and reopening examples", async () => {
    const data = carrying("absent", "absent");
    const api = exampleApi(data);
    let finish!: () => void;
    const copy = vi.spyOn(api, "copyText").mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    renderApp(data, "zh", api);
    openLibrarySettings();
    fireEvent.click(await screen.findByRole("button", { name: "查看使用示例" }));
    fireEvent.click(await screen.findByRole("button", { name: /复制提问「了解我的偏好」/ }));
    await waitFor(() => expect(copy).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole("button", { name: "收起使用示例" }));
    fireEvent.click(screen.getByRole("button", { name: "查看使用示例" }));
    const buttons = await screen.findAllByRole("button", { name: /^复制提问/ });
    expect(buttons.every((button) => button.hasAttribute("disabled"))).toBe(true);
    await act(async () => finish());
    await waitFor(() => expect(buttons.some((button) => button.hasAttribute("disabled"))).toBe(false));
  });

  it("checks for redirects before asking the agent to read the guide in English", async () => {
    const data = carrying("absent", "absent");
    data.clipboard = [];
    renderApp(data, "en", exampleApi(data));
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    fireEvent.click(screen.getByRole("button", { name: "Reuse conversations" }));
    fireEvent.click(await screen.findByRole("button", { name: "View examples" }));
    const buttons = await screen.findAllByRole("button", { name: /^Copy prompt/ });
    expect(buttons).toHaveLength(3);
    fireEvent.click(screen.getByRole("button", { name: /Copy prompt.*preferences/ }));
    await waitFor(() => expect(data.clipboard).toHaveLength(1));
    expect(data.clipboard[0]).toMatch(/^Review .*preferences.*\n\nThe library/);
    expect(data.clipboard[0]).toContain("Catch V1");
    expect(data.clipboard[0]).toContain('"Catch - abc"');
    expect(data.clipboard[0]).toMatch(/symlinks.*read AGENTS\.md/);
  });

  it("keeps another example from overwriting a pending copy and recovers from failure", async () => {
    const data = carrying("absent", "absent");
    data.clipboard = [];
    const api = exampleApi(data);
    let fail!: () => void;
    const copy = vi.spyOn(api, "copyText").mockImplementationOnce(
      () =>
        new Promise<void>((_, reject) => {
          fail = () => reject(new Error("clipboard unavailable"));
        }),
    );
    renderApp(data, "zh", api);
    openLibrarySettings();
    fireEvent.click(await screen.findByRole("button", { name: "查看使用示例" }));
    const preferences = await screen.findByRole("button", { name: /复制提问「了解我的偏好」/ });
    const progress = screen.getByRole("button", { name: /复制提问「接续之前的工作」/ });
    fireEvent.click(preferences);
    await waitFor(() => expect(copy).toHaveBeenCalledTimes(1));
    expect(progress.hasAttribute("disabled")).toBe(true);
    fireEvent.click(progress);
    await act(async () => fail());
    expect(copy).toHaveBeenCalledTimes(1);
    expect(await screen.findByText("未能复制，请重试。")).toBeTruthy();
    fireEvent.click(progress);
    await waitFor(() => expect(progress.textContent).toBe("已复制"));
    expect(screen.queryByText("未能复制，请重试。")).toBeNull();
    expect(data.clipboard[0]).toContain("目前进展");
  });

  it("checks availability again before copying and keeps removal available offline", async () => {
    const data = carrying("installed", "outdated");
    data.clipboard = [];
    const api = exampleApi(data);
    api.markdownLibrary = async () => "/external/Catch Sessions";
    renderApp(data, "zh", api);
    openLibrarySettings();
    fireEvent.click(await screen.findByRole("button", { name: "查看使用示例" }));
    const copy = await screen.findByRole("button", { name: /复制提问「回顾关键决策」/ });
    expect(screen.getAllByText(/归档对话和隐藏项目/)).toHaveLength(2);
    data.agentSkills = { ...data.agentSkills, library: null };
    fireEvent.click(copy);
    await screen.findByText(/无法读取会话库或 AGENTS/);
    expect(data.clipboard).toEqual([]);
    expect(screen.queryByRole("button", { name: /^复制提问/ })).toBeNull();
    expect(screen.getByRole("button", { name: "更新 Codex 的 Skill" }).hasAttribute("disabled")).toBe(true);
    expect(screen.getByRole("button", { name: "移除 Codex 的 Skill" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "移除 Claude Code 的 Skill" }));
    await waitFor(() => expect(api.callsOf("removeAgentSkill")).toEqual([["claude-code"]]));
  });

  it("refreshes availability on a guide-only generation checkpoint", async () => {
    const data = carrying("absent", "absent");
    data.agentSkills.library = null;
    const api = exampleApi(data);
    renderApp(data, "zh", api);
    openLibrarySettings();
    fireEvent.click(await screen.findByRole("button", { name: "查看使用示例" }));
    await screen.findByText(/无法读取会话库或 AGENTS/);
    expect(screen.queryByRole("button", { name: /^复制提问/ })).toBeNull();
    data.agentSkills = { ...data.agentSkills, library: "/Users/me/Catch Sessions" };
    act(() => api.announce({ sync: true }));
    expect(await screen.findAllByRole("button", { name: /^复制提问/ })).toHaveLength(3);
    expect(screen.getByRole("button", { name: "给 Codex 安装 Skill" }).hasAttribute("disabled")).toBe(false);
  });

  it("installs an agent's Skill on request, then removes it, showing each folder from home", async () => {
    const data = carrying("absent", "installed");
    let api = afterWrite(createFakeApi(data), "installAgentSkill", () => settingState(data, 0, "installed"));
    api = afterWrite(api, "removeAgentSkill", () => settingState(data, 0, "absent"));
    renderApp(data, "zh", api);
    openLibrarySettings();
    const card = await screen.findByRole("list", { name: "Agent Skill" });
    expect(screen.getByRole("heading", { level: 1, name: "会话复用" })).toBeTruthy();
    expect(screen.getByText("在本机阅读历史对话，也可以让 Agent 查阅原文，接着上次的工作。")).toBeTruthy();
    expect(within(card).getByText("~/.claude/skills/catch-dev")).toBeTruthy();
    expect(within(card).getByText("~/.codex/skills/catch-dev")).toBeTruthy();
    expect(within(card).getByText("未安装")).toBeTruthy();
    expect(screen.getByText(/Agent 读取的对话内容可能会发送给它使用的模型/)).toBeTruthy();

    fireEvent.click(within(card).getByRole("button", { name: "给 Claude Code 安装 Skill" }));
    await waitFor(() => expect(within(card).getAllByText("已安装")).toHaveLength(2));
    fireEvent.click(within(card).getByRole("button", { name: "移除 Claude Code 的 Skill" }));
    await waitFor(() => expect(within(card).getByText("未安装")).toBeTruthy());
    expect(api.callsOf("installAgentSkill")).toEqual([["claude-code"]]);
    expect(api.callsOf("removeAgentSkill")).toEqual([["claude-code"]]);
  });

  it("updates an outdated copy from its row", async () => {
    const data = carrying("outdated", "installed");
    const api = afterWrite(createFakeApi(data), "installAgentSkill", () =>
      settingState(data, 0, "installed"),
    );
    renderApp(data, "zh", api);
    openLibrarySettings();
    const card = await screen.findByRole("list", { name: "Agent Skill" });
    expect(within(card).getByText("需要更新")).toBeTruthy();
    fireEvent.click(within(card).getByRole("button", { name: "更新 Claude Code 的 Skill" }));
    await waitFor(() => expect(within(card).queryByText("需要更新")).toBeNull());
    expect(api.callsOf("installAgentSkill")).toEqual([["claude-code"]]);
  });

  it("shows a folder Catch did not write instead of replacing it, and cannot install before the agent has run", async () => {
    const data = carrying("foreign", "no_config_directory");
    const api = createFakeApi(data);
    renderApp(data, "zh", api);
    openLibrarySettings();
    const card = await screen.findByRole("list", { name: "Agent Skill" });
    expect(within(card).getByText(/这里已有一个 catch-dev 文件夹，不是 Catch 写的/)).toBeTruthy();
    expect(within(card).queryByRole("button", { name: "给 Claude Code 安装 Skill" })).toBeNull();
    fireEvent.click(within(card).getByRole("button", { name: /Claude Code 的 Skill 文件夹/ }));
    await waitFor(() => expect(api.callsOf("revealAgentSkill")).toEqual([["claude-code"]]));

    const install = within(card).getByRole("button", { name: "给 Codex 安装 Skill" });
    expect((install as HTMLButtonElement).disabled).toBe(true);
    expect(install.getAttribute("aria-describedby")).not.toBeNull();
    expect(document.getElementById(install.getAttribute("aria-describedby")!)?.textContent).toBe(
      "这台电脑上还没有 Codex 的配置目录，先运行一次 Codex 再安装",
    );
    expect(api.callsOf("installAgentSkill")).toEqual([]);
  });

  it("says why an install failed in Catch's words, with the system's behind 「详情」", async () => {
    const data = carrying("absent", "installed");
    const api = createFakeApi(data);
    vi.spyOn(api, "installAgentSkill").mockRejectedValueOnce({
      kind: "skill_failed",
      path: claude,
      detail: "Permission denied (os error 13)",
    });
    renderApp(data, "zh", api);
    openLibrarySettings();
    const card = await screen.findByRole("list", { name: "Agent Skill" });
    fireEvent.click(within(card).getByRole("button", { name: "给 Claude Code 安装 Skill" }));
    expect(
      await within(card).findByText(`没能安装 Skill：无法读写 ${claude}。请检查它是否存在、能否访问后再试。`),
    ).toBeTruthy();
    expectTechnicalDetails("Permission denied (os error 13)", card);
    expect(within(card).getByText("未安装")).toBeTruthy();
  });
  it("keeps the other agents' rows when one folder cannot be read, and reads it again on request", async () => {
    const data = carrying(
      { kind: "unreadable", path: `${claude}/.catch-skill.json`, detail: "Permission denied (os error 13)" },
      "absent",
    );
    const api = createFakeApi(data);
    renderApp(data, "zh", api);
    openLibrarySettings();
    const card = await screen.findByRole("list", { name: "Agent Skill" });
    expect(
      within(card).getByText(
        "读不到 ~/.claude/skills/catch-dev/.catch-skill.json，Catch 不会改动这个文件夹；检查它的权限后重试",
      ),
    ).toBeTruthy();
    expectTechnicalDetails("Permission denied (os error 13)", card);
    for (const change of [
      "给 Claude Code 安装 Skill",
      "移除 Claude Code 的 Skill",
      "更新 Claude Code 的 Skill",
    ]) {
      expect(within(card).queryByRole("button", { name: change })).toBeNull();
    }
    expect(within(card).getByRole("button", { name: "给 Codex 安装 Skill" })).toBeTruthy();

    settingState(data, 0, "installed");
    fireEvent.click(within(card).getByRole("button", { name: "重新读取 Claude Code 的 Skill" }));
    await waitFor(() => expect(within(card).getByText("已安装")).toBeTruthy());
  });
  it("shows a row's 重试 running only for the read that row asked for", async () => {
    const data = carrying(
      { kind: "unreadable", path: `${claude}/.catch-skill.json`, detail: "Permission denied (os error 13)" },
      "absent",
    );
    const api = createFakeApi(data);
    renderApp(data, "zh", api);
    openLibrarySettings();
    const card = await screen.findByRole("list", { name: "Agent Skill" });
    const retry = within(card).getByRole("button", { name: "重新读取 Claude Code 的 Skill" });

    // Installing Codex's reads the list again; that read is not Claude Code's retry.
    vi.spyOn(api, "agentSkills").mockImplementation(() => new Promise(() => {}));
    fireEvent.click(within(card).getByRole("button", { name: "给 Codex 安装 Skill" }));
    await waitFor(() => expect(api.callsOf("installAgentSkill")).toEqual([["codex"]]));
    await waitFor(() => expect(api.agentSkills).toHaveBeenCalled());
    expect(retry.getAttribute("aria-busy")).not.toBe("true");

    fireEvent.click(retry);
    expect(retry.getAttribute("aria-busy")).toBe("true");
  });
});
