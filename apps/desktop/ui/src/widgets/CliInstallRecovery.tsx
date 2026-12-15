import { useMutation } from "@tanstack/react-query";
import type { ReactNode } from "react";

import { errorDetail, useApi, type CliInstallView, type CliInstallResult } from "../api";
import { useMessages } from "../lib/i18n";
import { Button } from "../shared/Button";
import { SkeletonBlock } from "../shared/states";
import { useAgent } from "./agents";
import { CliMaintenanceStopped } from "./CliMaintenanceStopped";
import { ProblemText } from "./ProblemText";
import { useReadView } from "./ReadView";
import { cliInstallMessages } from "./cli-install-messages";
import { useCliInstall, type CliInstallAttempt } from "./useCliInstall";
import "./CliInstallRecovery.css";

export function CliInstallRecovery({
  agent,
  onReady,
  onCopy,
  footer,
  conversation = false,
}: {
  agent: string;
  onReady: () => Promise<void>;
  onCopy?: () => void;
  footer?: ReactNode;
  conversation?: boolean;
}) {
  const t = useMessages(cliInstallMessages);
  const info = useAgent(agent);
  const name = info?.name ?? agent;
  const flow = useCliInstall(agent, onReady, conversation);
  const view = useReadView(flow.plan, {
    title: t.readFailed,
    reading: <SkeletonBlock shape="line" label={t.reading} />,
  });
  if (flow.blocked) return <CliInstallStopped error={flow.blockedError} onCopy={onCopy} footer={footer} />;
  if (!view.ready) return view.shown;
  const plan = view.data;
  const refreshFailed = flow.refreshError !== undefined;
  const ready = plan.action === "ready" || (refreshFailed && flow.result?.failure === null);
  const login = flow.result?.authentication === "required" && ready && plan.blocked !== "updating";
  const installed = ready && (!plan.blocked || login);
  const unknown = flow.result?.authentication === "unknown";
  const reason =
    plan.blocked === "active_chats" && !login
      ? t.active
      : plan.blocked === "updating"
        ? t.busy
        : plan.action === "repair"
          ? t.repair
          : plan.action === "unsupported"
            ? t.unsupported
            : plan.action === "busy"
              ? t.busy
              : null;
  const failure = flow.result?.failure;
  const failed = failure || flow.error !== undefined;
  const failureText = installFailureText(t, failure, flow.attempt, plan.action);
  const primary = refreshFailed
    ? t.check
    : login
      ? t.login(name)
      : plan.action === "update"
        ? t.update
        : installed
          ? t.check
          : failed
            ? t.retry
            : t.install(name);
  return (
    <section className="cli-install-card" role="status" aria-busy={flow.busy || undefined}>
      <h3>{login ? t.loginTitle(name) : installed ? t.installed(name) : t.title(name)}</h3>
      <p>{login ? t.loginHint : installed ? t.readyHint : t.hint}</p>
      {reason && <ProblemText detail={plan.detail}>{reason}</ProblemText>}
      {plan.action === "update" && !plan.blocked && !plan.plan_id && (
        <ProblemText detail={null}>{t.updateUnavailable}</ProblemText>
      )}
      {!installed && plan.publisher && (
        <div className="cli-install-source">
          <span>{t.official(plan.publisher)}</span>
          <span>{t.scope}</span>
          {plan.location && <code>{plan.location}</code>}
        </div>
      )}
      {failed && (
        <ProblemText role="alert" detail={flow.result?.detail ?? errorDetail(flow.error ?? flow.plan.error)}>
          {failureText}
        </ProblemText>
      )}
      {refreshFailed && (
        <ProblemText role="alert" detail={errorDetail(flow.refreshError)}>
          {t.checkFailed}
        </ProblemText>
      )}
      {unknown && <p>{t.unknownAuth}</p>}
      {plan.phase && (
        <div className="cli-install-progress" aria-live="polite">
          <p>{t[plan.phase]}</p>
          <progress aria-label={t[plan.phase]} />
          <p>{t.noRestart}</p>
        </div>
      )}
      <div className="cli-install-actions">
        {!reason && (
          <Button
            variant="primary"
            pending={flow.run.pending || (refreshFailed && flow.check.pending) || Boolean(plan.phase)}
            disabled={!refreshFailed && (flow.check.pending || (plan.action === "update" && !plan.plan_id))}
            onClick={refreshFailed ? flow.check.start : flow.run.start}
          >
            {primary}
          </Button>
        )}
        {!flow.busy && (reason || (!installed && !refreshFailed)) && (
          <Button pending={flow.check.pending} onClick={flow.check.start}>
            {t.check}
          </Button>
        )}
        {!flow.busy && login && !refreshFailed && (
          <Button pending={flow.check.pending} onClick={flow.check.start}>
            {t.checkLogin}
          </Button>
        )}
        {plan.operation && (
          <Button pending={flow.cancel.pending} onClick={flow.cancel.start}>
            {plan.phase === "signing_in" ? t.cancelLogin : t.cancel}
          </Button>
        )}
        {onCopy && (
          <Button variant="ghost" onClick={onCopy}>
            {t.copy}
          </Button>
        )}
      </div>
      <InstallGuide agent={agent} login={login || unknown} />
      {footer && <div className="cli-install-other">{footer}</div>}
    </section>
  );
}

export function CliInstallStopped({
  error,
  onCopy,
  footer,
}: {
  error: unknown;
  onCopy?: () => void;
  footer?: ReactNode;
}) {
  return (
    <section className="cli-install-card" role="status">
      <CliMaintenanceStopped error={error} onCopy={onCopy} />
      {footer}
    </section>
  );
}

function InstallGuide({ agent, login }: { agent: string; login: boolean }) {
  const api = useApi();
  const info = useAgent(agent);
  const t = useMessages(cliInstallMessages);
  const url = login ? info?.sign_in_url : info?.install_url;
  const guide = useMutation({ mutationFn: () => api.openExternalUrl(url!) });
  return (
    <details className="cli-install-manual">
      <summary>{login ? t.manualLogin : t.manual}</summary>
      <p>{login ? t.manualLoginHint : t.manualHint}</p>
      <Button disabled={!url} pending={guide.isPending} onClick={() => guide.mutate()}>
        {t.guide}
      </Button>
      {guide.isError && (
        <ProblemText role="alert" detail={errorDetail(guide.error)}>
          {t.failed}
        </ProblemText>
      )}
    </details>
  );
}

function installFailureText(
  t: (typeof cliInstallMessages)["zh"],
  failure: CliInstallResult["failure"] | undefined,
  attempt: CliInstallAttempt,
  action: CliInstallView["action"],
): string {
  if (failure === "busy") return t.busy;
  if (failure === "active_chats") return t.active;
  if (failure === "plan_changed") return t.changed;
  if (attempt === "login") {
    if (action === "install") return t.loginMissing;
    if (action === "repair") return t.loginUnavailable;
    if (failure === "cancelled") return t.loginCancelled;
    if (failure === "timed_out") return t.loginTimedOut;
    return t.loginFailed;
  }
  if (failure === "integrity") return t.integrity;
  if (failure === "timed_out") return t.timedOut;
  if (failure === "cancelled") return t.cancelled;
  if (failure === "verification_failed") return t.verification;
  if (attempt === "update") return t.updateFailed;
  if (attempt === "check") return t.checkFailed;
  return t.failed;
}
