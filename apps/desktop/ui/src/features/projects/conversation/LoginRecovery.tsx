import { useMutation } from "@tanstack/react-query";

import { errorDetail, useApi } from "../../../api";
import { useMessages } from "../../../lib/i18n";
import { Button } from "../../../shared/Button";
import { ProblemText } from "../../../widgets/ProblemText";
import { CliMaintenanceStopped } from "../../../widgets/CliMaintenanceStopped";
import { cliInstallMessages } from "../../../widgets/cli-install-messages";
import { useCliInstall } from "../../../widgets/useCliInstall";
import { messages } from "./messages";

export function LoginRecovery({
  agent,
  name,
  url,
  detail,
  requestInterrupted,
  retrying,
  onRetry,
  onCopy,
  onClose,
}: {
  agent: string;
  name: string;
  url?: string;
  detail?: string | null;
  requestInterrupted?: boolean;
  retrying: boolean;
  onRetry?: () => void;
  onCopy?: () => void;
  onClose?: () => void;
}) {
  const api = useApi();
  const t = useMessages(messages);
  const labels = useMessages(cliInstallMessages);
  const flow = useCliInstall(
    agent,
    async () => {
      await onRetry?.();
    },
    "login",
  );
  const guide = useMutation({ mutationFn: () => api.openExternalUrl(url!) });
  const plan = flow.plan.data;
  const failure = flow.result?.failure;
  const occupied = plan?.blocked === "updating";
  const failed = failure || flow.error || flow.refreshError || (occupied && flow.result !== null);
  const diagnostic = flow.result?.detail ?? errorDetail(flow.error ?? flow.refreshError ?? flow.plan.error);
  if (flow.blocked)
    return (
      <section className="chat-recovery" role="status">
        <CliMaintenanceStopped error={flow.blockedError} onCopy={onCopy} />
      </section>
    );
  const reason = occupied
    ? labels.busy
    : flow.refreshError && plan?.phase
      ? t.loginProgressUnknown
      : failure === "busy"
        ? labels.busy
        : failure === "active_chats"
          ? t.loginActive
          : failure === "timed_out"
            ? labels.loginTimedOut
            : failure === "cancelled"
              ? labels.loginCancelled
              : labels.loginFailed;
  if (
    !occupied &&
    !onRetry &&
    !flow.busy &&
    flow.result?.authentication === "authenticated" &&
    !flow.result.failure
  ) {
    return (
      <section className="chat-recovery" role="status">
        <h3>{t.loginComplete(name)}</h3>
        <p>{t.resumeHandoffAfterLogin}</p>
        {onClose && (
          <Button variant="primary" onClick={onClose}>
            {t.closeEmptyHandoff}
          </Button>
        )}
      </section>
    );
  }
  return (
    <section className="chat-recovery" role="status">
      <h3>{t.loginRequired(name)}</h3>
      <ProblemText detail={detail}>{onRetry ? t.loginHint(name) : t.handoffLoginHint(name)}</ProblemText>
      {requestInterrupted && <p>{t.checkAfterLogin}</p>}
      {plan?.phase === "signing_in" && <p>{labels.signing_in}</p>}
      {failure === "manual_login" && !occupied && (
        <ProblemText role="alert" detail={diagnostic} detailsLabel={t.terminalSteps}>
          {t.terminalLogin(name)}
        </ProblemText>
      )}
      {(failure !== "manual_login" || occupied) && Boolean(failed) && (
        <ProblemText role="alert" detail={diagnostic}>
          {reason}
        </ProblemText>
      )}
      {!failed && flow.result?.authentication === "unknown" && <p>{labels.unknownAuth}</p>}
      {!failed && flow.result?.authentication === "required" && <p>{t.stillSignedOut}</p>}
      <div className="chat-recovery-actions">
        <Button
          variant="primary"
          pending={flow.run.pending}
          disabled={flow.busy || retrying}
          onClick={flow.run.start}
        >
          {labels.login(name)}
        </Button>
        <Button
          pending={flow.check.pending || retrying}
          disabled={flow.busy && plan?.phase !== "signing_in"}
          onClick={flow.check.start}
        >
          {labels.checkLogin}
        </Button>
        {plan?.phase === "signing_in" && plan.operation && (
          <Button pending={flow.cancel.pending} onClick={flow.cancel.start}>
            {labels.cancelLogin}
          </Button>
        )}
        {onCopy && (
          <Button variant="ghost" onClick={onCopy}>
            {t.copyContext}
          </Button>
        )}
        {onClose && (
          <Button variant="ghost" disabled={flow.busy || retrying} onClick={onClose}>
            {t.close}
          </Button>
        )}
      </div>
      <details>
        <summary>{labels.manualLogin}</summary>
        <p>{labels.manualLoginHint}</p>
        <Button disabled={!url} pending={guide.isPending} onClick={() => guide.mutate()}>
          {t.loginGuide}
        </Button>
        {guide.isError && (
          <ProblemText role="alert" detail={errorDetail(guide.error)}>
            {labels.loginFailed}
          </ProblemText>
        )}
      </details>
    </section>
  );
}
