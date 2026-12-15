import { LoginRecovery } from "./LoginRecovery";
import { useMutation, type UseQueryResult } from "@tanstack/react-query";

import {
  capabilityDetail,
  capabilityProblem,
  errorDetail,
  errorMessage,
  useApi,
  type ChatCapability,
} from "../../../api";
import { useLocale, useMessages } from "../../../lib/i18n";
import { useAgent, useAgentName } from "../../../widgets/agents";
import { Button } from "../../../shared/Button";
import { Icon } from "../../../shared/Icon";

import { ProblemText, CopyableErrorState } from "../../../widgets/ProblemText";
import { messages } from "./messages";
import { CliUpdateRecovery } from "./CliUpdateRecovery";
import { CliSetupRecovery } from "../../../widgets/CliSetupRecovery";

export function ReopenRecovery({
  title,
  reason,
  detail,
  hint,
  occupied = false,
  retrying = false,
  onRetry,
  onStartNew,
  onDismiss,
  dismissLabel,
}: {
  title: string;
  /** Why, in the UI language, when Catch has words for it. */
  reason?: string | null;
  /** The agent's or system's own words, behind 「详情」 at the end of the reason, hint or title. */
  detail: string | null;
  hint?: string;
  occupied?: boolean;
  /** 重新连接 is running: it shows so, and the other ways out wait for its answer. */
  retrying?: boolean;
  onRetry?: () => void;
  onStartNew?: () => void;
  onDismiss: () => void;
  dismissLabel?: string;
}) {
  const t = useMessages(messages);
  const iconDismiss = occupied || dismissLabel === undefined;
  const hinted = Boolean(occupied || hint || onRetry || onStartNew);
  const titleOnly = !hinted && !reason;
  const heading = <h3 className="reopen-failed-title">{occupied ? t.occupiedTitle : title}</h3>;
  return (
    <section
      className={occupied ? "reopen-failed occupied-recovery" : "reopen-failed"}
      role={occupied ? "status" : "alert"}
    >
      {iconDismiss && (
        <Button
          small
          variant="ghost"
          data-icon-only
          aria-label={occupied ? t.dismissOccupied : t.dismissRecovery}
          title={occupied ? t.dismissOccupied : t.dismissRecovery}
          disabled={retrying}
          onClick={onDismiss}
        >
          <Icon size={12} stroke={2.2}>
            <path d="M6 6l12 12M18 6L6 18" />
          </Icon>
        </Button>
      )}
      {/* With neither a reason nor a hint, the title is the only sentence 「详情」 can end. */}
      {titleOnly && detail ? (
        <ProblemText as="div" className="reopen-failed-heading" detail={detail}>
          {heading}
        </ProblemText>
      ) : (
        heading
      )}
      {!occupied && reason && <ProblemText detail={detail}>{reason}</ProblemText>}
      {hinted && (
        <ProblemText detail={!occupied && reason ? null : detail}>
          {occupied ? t.occupiedHint : (hint ?? (onRetry ? t.reconnectHint : t.newContextHint))}
        </ProblemText>
      )}
      <div className="reopen-failed-actions">
        {!iconDismiss && (
          <Button variant="ghost" disabled={retrying} onClick={onDismiss}>
            {dismissLabel}
          </Button>
        )}
        {onStartNew && (
          <Button variant={onRetry ? "ghost" : "primary"} disabled={retrying} onClick={onStartNew}>
            {occupied ? t.occupiedNewWithContext : t.newWithContext}
          </Button>
        )}
        {onRetry && (
          <Button variant="primary" pending={retrying} onClick={onRetry}>
            {t.reconnect}
          </Button>
        )}
      </div>
    </section>
  );
}

/**
 * Why no conversation with `agent` starts here: its CLI needs setting up, Catch is stopping, or the
 * check itself failed; each with a way to try again.
 */
export function CapabilityRecovery({
  agent,
  capabilities,
  onCopy,
  onReady,
}: {
  agent: string;
  capabilities: UseQueryResult<ChatCapability[]>;
  onCopy?: () => void;
  onReady: () => Promise<void>;
}) {
  const t = useMessages(messages);
  const locale = useLocale();
  const capability = capabilities.data?.find((each) => each.agent === agent);
  if (capability?.setup_issue === "old_cli")
    return (
      <CliUpdateRecovery
        agent={agent}
        detail={capabilityProblem(capability, locale)}
        onReady={onReady}
        onCopy={onCopy}
      />
    );
  if (capability?.setup_issue === "missing_cli")
    return (
      <CliSetupRecovery
        key={agent}
        agent={agent}
        onReady={onReady}
        onCopy={onCopy}
        fallback={
          <ChatRecovery
            agent={agent}
            kind="missing_cli"
            retrying={capabilities.isFetching}
            onRetry={() => void capabilities.refetch()}
            onCopy={onCopy}
          />
        }
      />
    );
  if (capability?.setup_issue)
    return (
      <ChatRecovery
        agent={agent}
        kind={capability.setup_issue}
        detail={capabilityProblem(capability, locale)}
        retrying={capabilities.isFetching}
        onRetry={() => void capabilities.refetch()}
        onCopy={onCopy}
      />
    );
  const detail = capabilityProblem(capability, locale) ?? errorMessage(capabilities.error, locale);
  const technical = capabilityProblem(capability, locale)
    ? capabilityDetail(capability)
    : errorDetail(capabilities.error);
  return (
    <CopyableErrorState
      title={t.cannotReopen}
      detail={detail}
      technical={technical}
      onRetry={() => capabilities.refetch()}
    />
  );
}

export function ChatRecovery({
  agent,
  kind,
  detail,
  requestInterrupted = false,
  retrying,
  onRetry,
  onCopy,
  onClose,
}: {
  agent: string;
  kind: "missing_cli" | "auth";
  detail?: string | null;
  requestInterrupted?: boolean;
  retrying: boolean;
  onRetry?: () => void;
  onCopy?: () => void;
  onClose?: () => void;
}) {
  const api = useApi();
  const t = useMessages(messages);
  const locale = useLocale();
  const name = useAgentName()(agent);

  const info = useAgent(agent);
  const guideUrl = info?.install_url;
  const guide = useMutation({ mutationFn: (url: string) => api.openExternalUrl(url) });
  if (kind === "auth")
    return (
      <LoginRecovery
        key={agent}
        agent={agent}
        name={name}
        url={info?.sign_in_url}
        detail={detail}
        requestInterrupted={requestInterrupted}
        retrying={retrying}
        onRetry={onRetry}
        onCopy={onCopy}
        onClose={onClose}
      />
    );
  const title = t.missingCli(name);
  return (
    <section className="chat-recovery" role="status">
      <h3>{title}</h3>
      <p>{t.installCliHint}</p>

      <div className="chat-recovery-actions">
        <Button
          variant="primary"
          onClick={() => guideUrl && guide.mutate(guideUrl)}
          pending={guide.isPending}
          disabled={!guideUrl}
        >
          {t.installGuide}
        </Button>
        {onRetry && (
          <Button onClick={onRetry} pending={retrying}>
            {t.recheckCli}
          </Button>
        )}
        {onCopy && (
          <Button variant="ghost" onClick={onCopy}>
            {t.copyContext}
          </Button>
        )}
        {onClose && (
          <Button variant="ghost" onClick={onClose}>
            {t.close}
          </Button>
        )}
      </div>
      {guide.isError && (
        <ProblemText className="chat-error" role="alert" detail={errorDetail(guide.error)}>
          {errorMessage(guide.error, locale)}
        </ProblemText>
      )}
    </section>
  );
}

export function DirectoryRecovery({
  path,
  choosing,
  onChoose,
  onCopy,
}: {
  path: string | null;
  choosing: boolean;
  onChoose: () => void;
  onCopy: () => void;
}) {
  const t = useMessages(messages);
  return (
    <section className="chat-recovery" role="alert">
      <h3>{t.missingDirectory}</h3>
      <p>{t.missingDirectoryHint}</p>
      {path && <code>{path}</code>}
      <div className="chat-recovery-actions">
        <Button variant="primary" onClick={onChoose} pending={choosing}>
          {t.chooseWorkingDirectory}
        </Button>
        <Button variant="ghost" onClick={onCopy}>
          {t.copyContext}
        </Button>
      </div>
    </section>
  );
}
