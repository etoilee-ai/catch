import { WindowDragRegion } from "../../shared/WindowDragRegion";
import { useMutation, useQuery, useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import { useId, useState } from "react";

import { useApi, type AgentSkill, type AgentSkills } from "../../api";
import { defineMessages, useMessages } from "../../lib/i18n";
import { isWindows } from "../../lib/platform";
import { agentSkillsQuery, sourceKeys } from "../../queries/sources";
import { Button } from "../../shared/Button";
import { usePendingAction } from "../../shared/pending";
import { AgentDot } from "../../shared/marks";
import { SkeletonRows } from "../../shared/states";
import { useAgentName } from "../../widgets/agents";
import { useShortPath } from "../../widgets/paths";
import { MarkdownLibrary } from "../../widgets/MarkdownLibrary";
import { ProblemText } from "../../widgets/ProblemText";
import { useReadView } from "../../widgets/ReadView";
import { SettingsProblem } from "./SettingsProblem";
import { ReuseExamples } from "./ReuseExamples";
import { showTerminalCommand, TerminalCommandSettings } from "./TerminalCommandSettings";
import "./SettingsPage.css";
import "./ReuseExamples.css";

const messages = defineMessages(
  {
    title: "会话复用",
    description: "在本机阅读历史对话，也可以让 Agent 查阅原文，接着上次的工作。",
    intro: "安装或更新后，Agent 能直接查阅 Markdown 会话库，包括归档对话和隐藏项目。",
    showExamples: "查看使用示例",
    hideExamples: "收起使用示例",
    agentSkill: "Agent Skill",
    readingSkills: "正在读取 Skill 的状态",
    cannotReadSkills: "读不到 Skill 的状态",
    cannotRefreshSkills: "Skill 的状态没能刷新，下面是上次读到的",
    retry: "重试",
    offline: "无法读取会话库或 AGENTS.md。请检查自动更新、保存位置和读取权限后重试。",
    consequence: "Agent 读取的对话内容可能会发送给它使用的模型。",
    absent: "未安装",
    installed: "已安装",
    outdated: "需要更新",
    foreign: (command: string) =>
      `这里已有一个 ${command} 文件夹，不是 Catch 写的或写好后被改过，Catch 不会动它；移走后可以安装`,
    noConfigDirectory: (agent: string) => `这台电脑上还没有 ${agent} 的配置目录，先运行一次 ${agent} 再安装`,
    unreadable: (path: string) => `读不到 ${path}，Catch 不会改动这个文件夹；检查它的权限后重试`,
    retryFor: (agent: string) => `重新读取 ${agent} 的 Skill`,
    install: "安装",
    installFor: (agent: string) => `给 ${agent} 安装 Skill`,
    remove: "移除",
    removeFrom: (agent: string) => `移除 ${agent} 的 Skill`,
    update: "更新",
    updateFor: (agent: string) => `更新 ${agent} 的 Skill`,
    revealFinder: "在 Finder 中显示",
    revealExplorer: "在资源管理器中显示",
    revealFor: (reveal: string, agent: string) => `${reveal}：${agent} 的 Skill 文件夹`,
    cannotInstall: "没能安装 Skill",
    cannotRemove: "没能移除 Skill",
    cannotUpdate: "没能更新 Skill",
    cannotReveal: "没能显示这个文件夹",
  },
  {
    title: "Reuse conversations",
    description: "Read past conversations locally or ask an agent to pick up where you left off.",
    intro:
      "Installing or updating lets the agent find the Markdown library, including archived conversations and hidden projects.",
    showExamples: "View examples",
    hideExamples: "Hide examples",
    agentSkill: "Agent Skill",
    readingSkills: "Reading the Skill’s status",
    cannotReadSkills: "Can’t read the Skill’s status",
    cannotRefreshSkills: "Couldn’t refresh the Skill’s status; showing what was last read",
    retry: "Retry",
    offline:
      "The library or AGENTS.md is unavailable. Check automatic updates, location and read permissions, then retry.",
    consequence: "Conversations your agent reads may be sent to its model.",
    absent: "Not installed",
    installed: "Installed",
    outdated: "Needs update",
    foreign: (command) =>
      `A ${command} folder is already here that Catch didn’t write, or that changed after Catch wrote it. Catch won’t touch it; move it away to install`,
    noConfigDirectory: (agent) =>
      `${agent} has no configuration folder on this computer yet. Run ${agent} once, then install`,
    unreadable: (path) =>
      `Can’t read ${path}, so Catch leaves this folder alone. Check its permissions, then retry`,
    retryFor: (agent) => `Read ${agent}’s Skill again`,
    install: "Install",
    installFor: (agent) => `Install the Skill for ${agent}`,
    remove: "Remove",
    removeFrom: (agent) => `Remove the Skill from ${agent}`,
    update: "Update",
    updateFor: (agent) => `Update the Skill for ${agent}`,
    revealFinder: "Show in Finder",
    revealExplorer: "Show in File Explorer",
    revealFor: (reveal, agent) => `${reveal}: ${agent}’s Skill folder`,
    cannotInstall: "Couldn’t install the Skill",
    cannotRemove: "Couldn’t remove the Skill",
    cannotUpdate: "Couldn’t update the Skill",
    cannotReveal: "Couldn’t show this folder",
  },
);

export function CommandLineSettings() {
  const t = useMessages(messages);
  const skills = useQuery(agentSkillsQuery(useApi()));
  const [expanded, setExpanded] = useState(false);
  return (
    <div className="settings-page">
      <WindowDragRegion />
      <section className="settings-content" aria-labelledby="command-line-title">
        <div className="reuse-heading">
          <h1 id="command-line-title" className="settings-title">
            {t.title}
          </h1>
          <button
            type="button"
            className="settings-link"
            data-tone="accent"
            aria-expanded={expanded}
            onClick={() => setExpanded(!expanded)}
          >
            {expanded ? t.hideExamples : t.showExamples}
          </button>
        </div>
        <p className="settings-intro">{t.description}</p>
        {expanded && <ReuseExamples />}
        <MarkdownLibrary />
        <AgentSkillSettings skills={skills} />
        {showTerminalCommand && <TerminalCommandSettings />}
      </section>
    </div>
  );
}

function AgentSkillSettings({ skills }: { skills: UseQueryResult<AgentSkills> }) {
  const t = useMessages(messages);
  const view = useReadView(skills, {
    title: t.cannotReadSkills,
    reading: <SkeletonRows count={2} label={t.readingSkills} />,
  });
  if (!view.ready) return view.shown;
  const { command, agents, library } = view.data;
  if (!agents.length) return null;
  return (
    <>
      <h2 className="settings-subtitle">{t.agentSkill}</h2>
      <p className="settings-description">{t.intro}</p>
      {/* A failed refresh keeps the rows last read, so say they may be out of date and why. */}
      {skills.isError && (
        <SettingsProblem read failed={t.cannotRefreshSkills} error={skills.error}>
          <Button onClick={() => skills.refetch()} pending={skills.isFetching}>
            {t.retry}
          </Button>
        </SettingsProblem>
      )}
      {!skills.isError && !library && (
        <div className="settings-description" role="status">
          {t.offline}{" "}
          <Button small onClick={() => skills.refetch()} pending={skills.isFetching}>
            {t.retry}
          </Button>
        </div>
      )}
      <ul className="settings-card" aria-label={t.agentSkill}>
        {agents.map((skill) => (
          <SkillRow
            key={skill.agent}
            skill={skill}
            command={command}
            available={!!library && !skills.isError}
          />
        ))}
      </ul>
      <p className="settings-hint">{t.consequence}</p>
    </>
  );
}

type Change = "install" | "remove";

function SkillRow({ skill, command, available }: { skill: AgentSkill; command: string; available: boolean }) {
  const api = useApi();
  const client = useQueryClient();
  const t = useMessages(messages);
  const agent = useAgentName()(skill.agent);
  const shortPath = useShortPath();
  const hintId = useId();
  const change = useMutation({
    mutationFn: (asked: Change) =>
      asked === "install" ? api.installAgentSkill(skill.agent) : api.removeAgentSkill(skill.agent),
    // Only a fresh read tells what the folder now holds; the button stays running until it answers.
    onSettled: () => client.invalidateQueries({ queryKey: sourceKeys.skills }),
  });
  const reveal = useMutation({ mutationFn: () => api.revealAgentSkill(skill.agent) });
  // This row's own retry: a read another row's change started is not this button's to show.
  const reread = usePendingAction(() => client.refetchQueries({ queryKey: sourceKeys.skills }));
  const running = change.isPending;
  const { state } = skill;
  const hint =
    state.kind === "foreign"
      ? t.foreign(command)
      : state.kind === "no_config_directory"
        ? t.noConfigDirectory(agent)
        : null;
  const failed =
    change.variables === "remove"
      ? t.cannotRemove
      : state.kind === "outdated"
        ? t.cannotUpdate
        : t.cannotInstall;
  return (
    <li className="settings-row" data-kind="agent">
      <AgentDot agent={skill.agent} />
      <div className="settings-row-main">
        <span className="settings-row-name">{agent}</span>
        <div>
          <code className="settings-path">{shortPath(skill.folder)}</code>
        </div>
        {hint !== null && (
          <span id={hintId} className="settings-row-hint">
            {hint}
          </span>
        )}
        {/* Whose the folder is cannot be told, so it offers nothing to change until it is read. */}
        {state.kind === "unreadable" && (
          <ProblemText as="span" className="settings-problem" detail={state.detail}>
            {t.unreadable(shortPath(state.path))}
          </ProblemText>
        )}
        {change.isError && <SettingsProblem failed={failed} error={change.error} />}
        {reveal.isError && <SettingsProblem failed={t.cannotReveal} error={reveal.error} />}
      </div>
      <div className="settings-source-status">
        {state.kind === "installed" && <span className="settings-meta">{t.installed}</span>}
        {(state.kind === "installed" || state.kind === "outdated") && (
          <Button
            small
            variant="ghost"
            aria-label={t.removeFrom(agent)}
            pending={running && change.variables === "remove"}
            disabled={running && change.variables !== "remove"}
            onClick={() => change.mutate("remove")}
          >
            {t.remove}
          </Button>
        )}
        {(state.kind === "absent" || state.kind === "outdated") && (
          <>
            <span className="settings-meta">{state.kind === "absent" ? t.absent : t.outdated}</span>
            <Button
              small
              aria-label={state.kind === "absent" ? t.installFor(agent) : t.updateFor(agent)}
              disabled={!available || (running && change.variables !== "install")}
              pending={running && change.variables === "install"}
              onClick={() => change.mutate("install")}
            >
              {state.kind === "absent" ? t.install : t.update}
            </Button>
          </>
        )}
        {state.kind === "foreign" && (
          <RevealButton agent={agent} pending={reveal.isPending} onReveal={() => reveal.mutate()} />
        )}
        {/* Nothing reads the folder until the agent has made its own, so there is nowhere to install yet. */}
        {state.kind === "no_config_directory" && (
          <Button small disabled aria-label={t.installFor(agent)} aria-describedby={hintId}>
            {t.install}
          </Button>
        )}
        {state.kind === "unreadable" && (
          <Button small aria-label={t.retryFor(agent)} pending={reread.pending} onClick={reread.start}>
            {t.retry}
          </Button>
        )}
      </div>
    </li>
  );
}

function RevealButton({
  agent,
  pending,
  onReveal,
}: {
  agent: string;
  pending: boolean;
  onReveal: () => void;
}) {
  const t = useMessages(messages);
  const label = isWindows ? t.revealExplorer : t.revealFinder;
  return (
    <Button small aria-label={t.revealFor(label, agent)} pending={pending} onClick={onReveal}>
      {label}
    </Button>
  );
}
