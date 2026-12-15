import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { errorDetail, failureSentence, isExitUnconfirmed, useApi, type Agent } from "../api";
import { defineMessages, useLocale, useMessages } from "../lib/i18n";
import { cliInstallPlansQuery } from "../queries/chat";
import { Button } from "../shared/Button";
import { SkeletonBlock } from "../shared/states";
import { useAgents } from "./agents";
import { CliInstallRecovery } from "./CliInstallRecovery";
import { CliMaintenanceStopped } from "./CliMaintenanceStopped";
import { ProblemText } from "./ProblemText";
import { useReadView } from "./ReadView";

const messages = defineMessages(
  {
    noHistory: "还没有本机对话",
    hint: "在常用的 Agent 中开始一条对话，Catch 会自动读取。",
    install: (name: string) => `安装 ${name} CLI`,
    installed: (name: string) => `${name} CLI 已安装`,
    reading: "正在检查本机 CLI…",
    failed: "没能检查 CLI 安装状态",
    guideFailed: (name: string) => `没能打开 ${name} CLI 的安装指引`,
  },
  {
    noHistory: "No local conversations yet",
    hint: "Start a conversation in your usual agent and Catch will read it automatically.",
    install: (name) => `Install ${name} CLI`,
    installed: (name) => `${name} CLI is installed`,
    reading: "Checking local CLIs…",
    failed: "Couldn't check CLI installations",
    guideFailed: (name) => `Couldn’t open the ${name} CLI install guide`,
  },
);

export function SourceInstallOptions() {
  const api = useApi();
  const t = useMessages(messages);
  const locale = useLocale();
  const [failed, setFailed] = useState<Record<string, unknown>>({});
  const agents = useAgents().data ?? [];
  const query = useQuery(
    cliInstallPlansQuery(
      api,
      agents.map((agent) => agent.id),
    ),
  );
  const view = useReadView(query, {
    title: t.failed,
    reading: <SkeletonBlock shape="line" label={t.reading} />,
  });
  if (isExitUnconfirmed(query.error))
    return (
      <section className="source-setup-card">
        <CliMaintenanceStopped error={query.error} />
      </section>
    );
  if (!view.ready) return view.shown;
  const automatic = view.data.filter(({ plan }) => plan.publisher !== null);
  const other = view.data.filter(({ plan }) => plan.publisher === null);
  const alternatives =
    other.length === 0 ? null : (
      <div className="source-setup-actions">
        {other.map(({ agent, plan }) => {
          const info = agents.find((each) => each.id === agent);
          return !info ? null : plan.action === "ready" || plan.action === "update" ? (
            <span key={agent}>{t.installed(info.name)}</span>
          ) : (
            <InstallGuide
              key={agent}
              agent={info}
              problemId={failed[agent] === undefined ? undefined : `install-guide-problem-${agent}`}
              onFailed={(error) => setFailed((all) => ({ ...all, [agent]: error }))}
            />
          );
        })}
        {agents.map((agent) =>
          failed[agent.id] === undefined ? null : (
            <ProblemText
              key={agent.id}
              id={`install-guide-problem-${agent.id}`}
              className="source-setup-error"
              role="alert"
              detail={errorDetail(failed[agent.id])}
            >
              {failureSentence(t.guideFailed(agent.name), failed[agent.id], locale)}
            </ProblemText>
          ),
        )}
      </div>
    );
  return (
    <>
      {automatic.map(({ agent }, index) => (
        <CliInstallRecovery
          key={agent}
          agent={agent}
          footer={index === 0 ? alternatives : undefined}
          onReady={async () => {
            await api.rescanSources();
          }}
        />
      ))}
      {automatic.length === 0 && alternatives && (
        <section className="source-setup-card">
          <h3>{t.noHistory}</h3>
          <p>{t.hint}</p>
          {alternatives}
        </section>
      )}
    </>
  );
}

function InstallGuide({
  agent,
  problemId,
  onFailed,
}: {
  agent: Agent;
  problemId: string | undefined;
  onFailed: (error: unknown) => void;
}) {
  const api = useApi();
  const t = useMessages(messages);
  const guide = useMutation({
    mutationFn: () => api.openExternalUrl(agent.install_url),
    onMutate: () => onFailed(undefined),
    onError: onFailed,
  });
  return (
    <>
      <Button onClick={() => guide.mutate()} pending={guide.isPending} aria-describedby={problemId}>
        {t.install(agent.name)}
      </Button>
    </>
  );
}
