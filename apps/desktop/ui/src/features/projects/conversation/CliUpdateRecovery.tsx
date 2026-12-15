import { useId } from "react";

import { errorDetail, useApi, type CliUpdateResult, type CliUpdateView } from "../../../api";
import { useMessages } from "../../../lib/i18n";
import { SkeletonBlock } from "../../../shared/states";
import { Button } from "../../../shared/Button";
import { CopyButton } from "../../../shared/CopyButton";
import { ProblemText } from "../../../widgets/ProblemText";
import { CliMaintenanceStopped } from "../../../widgets/CliMaintenanceStopped";
import { useReadView } from "../../../widgets/ReadView";
import { useAgentName } from "../../../widgets/agents";
import { cliUpdateMessages } from "./cli-update-messages";
import { messages } from "./messages";
import { useCliUpdate } from "./useCliUpdate";
import "./CliUpdateRecovery.css";

export function CliUpdateRecovery({
  agent,
  detail,
  onReady,
  onCopy,
}: {
  agent: string;
  detail?: string | null;
  onReady: () => Promise<void>;
  onCopy?: () => void;
}) {
  const t = useMessages(cliUpdateMessages);
  const common = useMessages(messages);
  const name = useAgentName()(agent);
  const flow = useCliUpdate(agent, onReady);
  const plan = useReadView(flow.plan, {
    title: t.planFailed,
    reading: <SkeletonBlock shape="line" label={t.preparing} />,
  });
  const available = plan.ready ? plan.data : null;
  const automatic = Boolean(available?.automatic && !available.blocked);
  const manual = flow.manual;
  const hasCommands = Boolean(available?.commands.length);
  const manualId = useId();
  const reasonText = useUpdateReason(available);
  const failure = flow.state.kind === "failed" ? flow.state.result : null;
  const failureText = useUpdateFailure(failure);
  if (flow.blocked)
    return (
      <section className="chat-recovery" role="status">
        <CliMaintenanceStopped error={flow.blockedError} onCopy={onCopy} />
      </section>
    );
  const reason = available?.blocked ?? available?.reason;
  const canRecheck = reason === "active_chats" || reason === "updating" || (automatic && !available?.plan_id);
  return (
    <section className="chat-recovery" role="status">
      <h3>{common.updateCli(name)}</h3>
      <ProblemText detail={detail}>{t.hint}</ProblemText>
      {!plan.ready ? (
        plan.shown
      ) : (
        <>
          {automatic && available?.commands[0] && <p>{t.scope(name, available.commands[0].method)}</p>}
          {!automatic && <p>{reasonText}</p>}
          {automatic && !available?.plan_id && <p>{t.unbound}</p>}
          {flow.busy && <p aria-live="polite">{flow.state.kind === "updating" ? t.updating : t.checking}</p>}
          {(failure || flow.state.kind === "error") && (
            <ProblemText
              role="alert"
              detail={
                failure?.detail ??
                errorDetail(flow.state.kind === "error" ? flow.state.error : flow.plan.error)
              }
            >
              {failureText}
            </ProblemText>
          )}
          <div className="chat-recovery-actions">
            {automatic && (
              <Button
                variant="primary"
                pending={flow.update.pending}
                disabled={flow.check.pending || !available?.plan_id}
                onClick={flow.update.start}
              >
                {t.update}
              </Button>
            )}
            {hasCommands && (
              <Button
                variant={!automatic && !manual && !canRecheck ? "primary" : "ghost"}
                disabled={flow.busy}
                aria-expanded={manual}
                aria-controls={manualId}
                onClick={flow.toggleManual}
              >
                {manual ? t.hideManual : automatic || canRecheck ? t.manual : t.showManual}
              </Button>
            )}
            {(manual || canRecheck || (!automatic && !hasCommands)) && (
              <Button
                variant={automatic ? "secondary" : "primary"}
                pending={flow.check.pending}
                disabled={flow.update.pending}
                onClick={flow.check.start}
              >
                {t.check}
              </Button>
            )}
            {onCopy && (
              <Button variant="ghost" onClick={onCopy}>
                {common.copyContext}
              </Button>
            )}
          </div>
          {manual && available && <ManualCommands id={manualId} plan={available} />}
        </>
      )}
    </section>
  );
}

export function ManualCommands({
  id,
  plan,
  standalone = false,
}: {
  id: string;
  plan: CliUpdateView;
  standalone?: boolean;
}) {
  const t = useMessages(cliUpdateMessages);
  return (
    <div id={id} className="cli-update-manual">
      {plan.commands.length > 0 && (
        <p>
          {standalone
            ? t.standaloneManual
            : plan.reason === "unknown_installation"
              ? t.chooseMethod
              : t.manualHint}
        </p>
      )}
      {plan.commands.map((command) => (
        <UpdateCommand
          key={command.command}
          command={command.command}
          label={t.method(command.method)}
          copyLabel={t.copyCommand(command.method)}
        />
      ))}
    </div>
  );
}

function UpdateCommand({ command, label, copyLabel }: { command: string; label: string; copyLabel: string }) {
  const api = useApi();
  return (
    <div className="cli-update-command">
      <span>{label}</span>
      <div>
        <code>{command}</code>
        <CopyButton text={command} label={copyLabel} onCopy={api.copyText} />
      </div>
    </div>
  );
}

export function useUpdateReason(available: CliUpdateView | null) {
  const t = useMessages(cliUpdateMessages);
  const reason = available?.blocked ?? available?.reason;
  return reason === "custom_path"
    ? t.custom
    : reason === "missing_manager"
      ? t.missingManager
      : reason === "active_chats"
        ? t.active
        : reason === "updating"
          ? t.occupied
          : reason === "unsupported"
            ? t.unsupported
            : reason === "requires_elevation"
              ? t.elevation
              : t.unknown;
}

export function useUpdateFailure(failure: CliUpdateResult | null) {
  const t = useMessages(cliUpdateMessages);
  return failure?.failure === "plan_changed"
    ? t.planChanged
    : failure?.failure === "verification_failed"
      ? t.verificationFailed
      : failure?.failure === "timed_out"
        ? t.timeout
        : failure?.failure === "active_chats"
          ? t.active
          : failure?.failure === "updating"
            ? t.occupied
            : failure?.failure === "starting"
              ? t.starting
              : t.updateFailed;
}
