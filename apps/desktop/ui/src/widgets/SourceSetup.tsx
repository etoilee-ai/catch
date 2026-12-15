import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { errorDetail, errorMessage, isolatedText, readProblemDetail, type ReadProblem, useApi } from "../api";
import { defineMessages, useLocale, useMessages } from "../lib/i18n";
import { isMac } from "../lib/platform";
import { syncStateQuery } from "../queries/app";
import { sourceDirectoriesQuery, sourceHealthQuery } from "../queries/sources";
import { useAgent, useAgentName, useAgents } from "./agents";
import { Button } from "../shared/Button";
import { useOpenPlace } from "../shared/navigation";
import { useShortPath } from "./paths";
import "./SourceSetup.css";
import { ProblemText } from "./ProblemText";
import { SourceInstallOptions } from "./SourceInstallOptions";

const messages = defineMessages(
  {
    noHistory: "还没有本机对话",
    startAgent: "在常用的 Agent 中开始一条对话，Catch 会自动读取。",
    install: (agent: string) => `安装 ${agent} CLI`,
    cannotOpenGuide: (agent: string) => `没能打开 ${agent} CLI 的安装指引`,
    historyMissing: "已有对话但没找到",
    chooseHint: "如果用了自定义位置，选择 Agent 保存会话的配置目录。",
    choose: "选择会话位置",
    chooseInSettings: "在设置中选择会话位置",
    chooseAgent: (agent: string) => `选择 ${agent} 会话位置`,
    changeFolder: "更换配置目录…",
    changeAgentFolder: (agent: string) => `更换 ${agent} 的配置目录`,
    resetFolder: "恢复默认位置",
    picker: (agent: string, subfolder: string) => `选择 ${agent} 的配置目录，里面应有 ${subfolder}`,
    folders: (names: string[]) => names.join(" 或 "),
    reset: (agent: string) => `恢复 ${agent} 默认位置`,
    savingDirectory: "正在保存…",
    savingAgent: (agent: string) => `正在保存 ${agent} 会话位置`,
    rescan: "立即重新扫描",
    partial: "部分来源未读到",
    available: "已找到的项目仍可先打开。",
    showSources: "查看未读到的来源",
    permission: "无读取权限",
    readFailed: "读取失败",
    isolated: (why: string) => `${why}，已隔离`,
    howToAllow: "查看授权步骤",
    macSteps:
      "打开「系统设置 → 隐私与安全性 → 文件与文件夹」。若 Catch 已列出，请允许它读取对应位置。其他目录可在 Finder 的「显示简介 → 共享与权限」检查当前账户的读取权限。完成后回到 Catch 重新扫描。",
    windowsSteps:
      "在文件资源管理器中找到上面的目录，打开「属性 → 安全」，检查当前账户是否有读取权限。如需管理员协助，请让目录所有者或管理员授权，然后回到 Catch 重新扫描。",
    incomplete: (reason: string) => `有内容没读到：${reason}`,
  },
  {
    noHistory: "No local conversations yet",
    startAgent: "Start a conversation in your usual agent and Catch will read it automatically.",
    install: (agent) => `Install ${agent} CLI`,
    cannotOpenGuide: (agent) => `Couldn’t open the ${agent} CLI install guide`,
    historyMissing: "Can't find existing conversations",
    chooseHint: "If you use a custom location, choose the agent's configuration folder.",
    choose: "Choose session location",
    chooseInSettings: "Choose session location in Settings",
    chooseAgent: (agent) => `Choose ${agent} session location`,
    changeFolder: "Change configuration folder…",
    changeAgentFolder: (agent) => `Change ${agent} configuration folder`,
    resetFolder: "Reset to default",
    picker: (agent, subfolder) => `Choose the ${agent} configuration folder containing ${subfolder}`,
    folders: (names) => names.join(" or "),
    reset: (agent) => `Reset ${agent} to its default location`,
    savingDirectory: "Saving…",
    savingAgent: (agent) => `Saving ${agent} session location`,
    rescan: "Scan again now",
    partial: "Some sources couldn't be read",
    available: "The projects already found are ready to open.",
    showSources: "See which sources couldn't be read",
    permission: "Read permission denied",
    readFailed: "Couldn't read",
    isolated: (why) => `${why.charAt(0).toUpperCase()}${why.slice(1)}; isolated`,
    howToAllow: "See how to allow access",
    macSteps:
      "Open System Settings → Privacy & Security → Files and Folders. If Catch is listed, allow access to the relevant location. For other folders, open Get Info → Sharing & Permissions in Finder and check your account’s read access. Then return to Catch and scan again.",
    windowsSteps:
      "Find the folder above in File Explorer, open Properties → Security, and check your account’s read access. If an administrator is needed, ask the folder owner or administrator for read access and then scan again in Catch.",
    incomplete: (reason) => `Some content couldn't be read: ${reason}`,
  },
);

export function RescanButton() {
  const api = useApi();
  const t = useMessages(messages);
  const locale = useLocale();
  const sync = useQuery(syncStateQuery(api)).data;
  const rescan = useMutation({ mutationFn: () => api.rescanSources() });
  const pending =
    rescan.isPending ||
    sync?.state === "starting" ||
    sync?.state === "importing" ||
    sync?.state === "reindexing";
  return (
    <>
      <Button onClick={() => rescan.mutate()} pending={rescan.isPending} disabled={pending}>
        {t.rescan}
      </Button>
      {rescan.isError && (
        <ProblemText className="source-setup-error" role="alert" detail={errorDetail(rescan.error)}>
          {errorMessage(rescan.error, locale)}
        </ProblemText>
      )}
    </>
  );
}

/** The folder chooser uses the same validation and writer from either onboarding or Settings. */
export function SourceDirectoryControls({
  agent,
  inSettings = false,
}: {
  agent: string;
  inSettings?: boolean;
}) {
  const api = useApi();
  const t = useMessages(messages);
  const locale = useLocale();
  const name = useAgentName()(agent);
  const folders = useAgent(agent)?.session_folders ?? [];
  const directories = useQuery({ ...sourceDirectoriesQuery(api), enabled: inSettings });
  const [writing, setWriting] = useState<"choose" | "reset" | null>(null);
  const change = useMutation({
    mutationFn: async (reset: boolean) => {
      const directory = reset ? null : await api.pickDirectory(t.picker(name, t.folders(folders)));
      if (!reset && directory === null) return;
      setWriting(reset ? "reset" : "choose");
      try {
        await api.setSourceDirectory(agent, directory);
      } finally {
        setWriting(null);
      }
    },
  });
  return (
    <div className="source-setup-actions" data-settings={inSettings || undefined}>
      <Button
        small={inSettings}
        variant={inSettings ? "ghost" : "secondary"}
        onClick={() => change.mutate(false)}
        disabled={change.isPending}
        aria-busy={writing === "choose" || undefined}
        aria-label={
          writing === "choose" ? t.savingAgent(name) : inSettings ? t.changeAgentFolder(name) : undefined
        }
      >
        {writing === "choose" ? t.savingDirectory : inSettings ? t.changeFolder : t.chooseAgent(name)}
      </Button>
      {inSettings && directories.data?.[agent] !== undefined && (
        <Button
          small
          variant="ghost"
          onClick={() => change.mutate(true)}
          disabled={change.isPending}
          aria-busy={writing === "reset" || undefined}
          aria-label={writing === "reset" ? t.savingAgent(name) : t.reset(name)}
        >
          {writing === "reset" ? t.savingDirectory : t.resetFolder}
        </Button>
      )}
      {writing !== null && (
        <span className="visually-hidden" role="status">
          {t.savingAgent(name)}
        </span>
      )}
      {change.isError && (
        <ProblemText className="source-setup-error" role="alert" detail={errorDetail(change.error)}>
          {errorMessage(change.error, locale)}
        </ProblemText>
      )}
    </div>
  );
}

export function SourceSetup() {
  const t = useMessages(messages);
  const open = useOpenPlace();
  const agents = useAgents().data ?? [];
  const [choosing, setChoosing] = useState(false);
  return (
    <div className="source-setup">
      <SourceInstallOptions />
      <section className="source-setup-card">
        <h3>{t.historyMissing}</h3>
        <p>{t.chooseHint}</p>
        <div className="source-setup-actions">
          {open ? (
            <Button variant="tonal" onClick={() => open({ page: "settings", section: "sources" })}>
              {t.chooseInSettings}
            </Button>
          ) : (
            <Button variant="tonal" onClick={() => setChoosing(!choosing)} aria-expanded={choosing}>
              {t.choose}
            </Button>
          )}
          <RescanButton />
        </div>
        {open === null &&
          choosing &&
          agents.map((agent) => <SourceDirectoryControls agent={agent.id} key={agent.id} />)}
      </section>
    </div>
  );
}

export function SourceRecovery({
  reason,
  detail,
  hasProjects = false,
}: {
  reason: string;
  /** The system's words for what the sync missed, for 「详情」. */
  detail?: string | null;
  hasProjects?: boolean;
}) {
  const api = useApi();
  const t = useMessages(messages);
  const name = useAgentName();
  const shortPath = useShortPath();
  const health = useQuery(sourceHealthQuery(api));
  const failures =
    health.data?.flatMap((source) => source.unreadable.map((file) => ({ ...file, agent: source.agent }))) ??
    [];
  const hasPermissionProblem = failures.some((failure) => failure.permission_denied);
  return (
    <section className="source-setup-card source-recovery">
      <h3>{t.partial}</h3>
      {hasProjects && <p>{t.available}</p>}
      <details open>
        <summary>{t.showSources}</summary>
        {failures.length === 0 ? (
          <ProblemText role="status" detail={detail}>
            {t.incomplete(reason)}
          </ProblemText>
        ) : (
          <ul className="source-recovery-list">
            {failures.map((failure) => (
              <li key={`${failure.agent}:${failure.path}`}>
                <strong>{name(failure.agent)}</strong> <code>{shortPath(failure.path)}</code>
                <ReadFailure failure={failure} />
              </li>
            ))}
          </ul>
        )}
        {hasPermissionProblem && <AccessSteps />}
        <div className="source-setup-actions">
          <RescanButton />
        </div>
      </details>
    </section>
  );
}

/** Why a place could not be read, as every source screen labels it, with the system's words in 「详情」. */
export function ReadFailure({
  failure,
  className,
}: {
  failure: { problem: ReadProblem; permission_denied?: boolean };
  className?: string;
}) {
  const t = useMessages(messages);
  const locale = useLocale();
  const { problem } = failure;
  return (
    <ProblemText as="span" className={className} detail={readProblemDetail(problem)}>
      {failure.permission_denied
        ? t.permission
        : problem.code === "isolated"
          ? t.isolated(isolatedText(problem.reason, locale))
          : t.readFailed}
    </ProblemText>
  );
}

/** How to let Catch read a refused location on this platform, collapsed until asked for. */
export function AccessSteps() {
  const t = useMessages(messages);
  return (
    <details>
      <summary>{t.howToAllow}</summary>
      <p>{isMac ? t.macSteps : t.windowsSteps}</p>
    </details>
  );
}
