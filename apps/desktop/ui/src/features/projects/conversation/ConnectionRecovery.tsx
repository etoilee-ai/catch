import type { UseQueryResult } from "@tanstack/react-query";
import { useEffect, useRef } from "react";

import {
  errorDetail,
  knownErrorMessage,
  type ChatCapability,
  type ChatSnapshot,
  errorMessage,
} from "../../../api";
import { useLocale, useMessages } from "../../../lib/i18n";
import { CapabilityRecovery, ChatRecovery, DirectoryRecovery, ReopenRecovery } from "./ChatRecovery";
import { messages } from "./messages";
import type { useChatConnection } from "./useChatConnection";
import { ProblemText } from "../../../widgets/ProblemText";
import { CliReleaseCheck } from "./CliReleaseCheck";
import { CliUpdateRecovery } from "./CliUpdateRecovery";
import { CliSetupRecovery } from "../../../widgets/CliSetupRecovery";

export function ConnectionRecovery({
  agent,
  connection,
  view,
  branch,
  archivedOnly,
  capabilities,
  capabilityAvailable,
  error,
  currentId,
  connect,
  close,
  copyContext,
}: {
  agent: string;
  connection: ReturnType<typeof useChatConnection>;
  view: ChatSnapshot | undefined;
  branch: boolean;
  archivedOnly: boolean;
  capabilities: UseQueryResult<ChatCapability[]>;
  capabilityAvailable: boolean | undefined;
  error: { error: unknown } | null;
  currentId: string;
  connect: (runtimeId?: string) => Promise<void>;
  close: (runtimeId: string) => void;
  copyContext: () => void;
}) {
  const t = useMessages(messages);
  const locale = useLocale();
  const { handoff, opening, choosingDirectory, issue, missingDirectory, oldCli, missingCli } = connection;
  const archiveIssue = issue?.kind === "archived" || ((oldCli || missingCli) && archivedOnly);
  const recovered = useRecoveredCli(agent, currentId, capabilities, connect);
  const occupied = view?.phase === "occupied";
  if (!view && !branch && !archivedOnly && !handoff && connection.cliUpdate) {
    return <CliReleaseCheck key={agent + currentId} agent={agent} onClose={connection.dismiss} />;
  }
  const startRecovery = () => connection.startHandoff("recover");
  return (
    <>
      {!branch && !handoff && missingDirectory && (
        <DirectoryRecovery
          path={missingDirectory.path}
          choosing={choosingDirectory}
          onChoose={() => void connection.chooseDirectory()}
          onCopy={copyContext}
        />
      )}
      {!view &&
        !branch &&
        !handoff &&
        issue !== null &&
        !missingDirectory &&
        ((!oldCli && !missingCli) || archiveIssue) && (
          <ReopenRecovery
            title={t.cannotReopen}
            reason={archiveIssue ? null : knownErrorMessage(issue.error, locale)}
            detail={archiveIssue ? null : errorDetail(issue.error, locale)}
            hint={archiveIssue ? t.archive : undefined}
            onRetry={archiveIssue ? undefined : () => void connect()}
            onStartNew={startRecovery}
            onDismiss={connection.dismiss}
          />
        )}
      {!view && !branch && !archivedOnly && !handoff && missingCli && (
        <CliSetupRecovery
          key={`${agent}/${currentId}`}
          agent={agent}
          onReady={recovered}
          onCopy={copyContext}
          fallback={
            <ChatRecovery
              agent={agent}
              kind="missing_cli"
              retrying={opening}
              onRetry={() => void connect()}
              onCopy={copyContext}
            />
          }
        />
      )}
      {!view && !branch && !archivedOnly && !handoff && oldCli ? (
        <CliUpdateRecovery
          key={`${agent}/${currentId}`}
          agent={agent}
          detail={issue?.kind === "failed" ? knownErrorMessage(issue.error, locale) : null}
          onCopy={currentId ? copyContext : undefined}
          onReady={recovered}
        />
      ) : (
        !view &&
        !missingCli &&
        !branch &&
        !archivedOnly &&
        !handoff &&
        (capabilityAvailable === false || capabilities.isError) && (
          <CapabilityRecovery
            key={`${agent}/${currentId}`}
            agent={agent}
            capabilities={capabilities}
            onCopy={currentId ? copyContext : undefined}
            onReady={recovered}
          />
        )
      )}
      {!handoff && view?.auth_required && view.phase === "failed" && (
        <ChatRecovery
          key={view.runtime_id}
          agent={agent}
          kind="auth"
          detail={view.error ? errorDetail(view.error, locale) : null}
          requestInterrupted={view.turn > 0}
          retrying={opening}
          onRetry={currentId ? () => connect(view.runtime_id) : undefined}
          onCopy={currentId ? copyContext : undefined}
          onClose={() => close(view.runtime_id)}
        />
      )}
      {error && (
        <ProblemText className="chat-error" role="alert" detail={errorDetail(error.error, locale)}>
          {errorMessage(error.error, locale)}
        </ProblemText>
      )}
      {view && (occupied || (view.phase === "failed" && !view.auth_required)) && !handoff && (
        <ReopenRecovery
          key={view.runtime_id}
          title={view.turn > 0 ? t.connectionInterrupted : t.cannotReopen}
          occupied={occupied}
          reason={view.error ? knownErrorMessage(view.error, locale) : null}
          detail={view.error ? errorDetail(view.error, locale) : null}
          retrying={opening}
          onRetry={currentId ? () => void connect(view.runtime_id) : undefined}
          onStartNew={currentId ? startRecovery : undefined}
          onDismiss={() => close(view.runtime_id)}
          dismissLabel={t.close}
        />
      )}
    </>
  );
}

function useRecoveredCli(
  agent: string,
  currentId: string,
  capabilities: UseQueryResult<ChatCapability[]>,
  connect: (runtimeId?: string) => Promise<void>,
) {
  const active = useRef({ agent, currentId });
  useEffect(() => {
    active.current = { agent, currentId };
  }, [agent, currentId]);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  return async () => {
    const fresh = await capabilities.refetch();
    if (fresh.isError) throw fresh.error;
    if (
      mounted.current &&
      active.current.agent === agent &&
      active.current.currentId === currentId &&
      fresh.data?.some((each) => each.agent === agent && each.available)
    )
      await connect();
  };
}
