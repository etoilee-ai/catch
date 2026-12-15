import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";

import { errorDetail, useApi, type CliUpdateResult } from "../../../api";
import { useMessages } from "../../../lib/i18n";
import { chatKeys, cliReleaseQuery } from "../../../queries/chat";
import { Button } from "../../../shared/Button";
import { Icon } from "../../../shared/Icon";
import { PaneClose } from "../../../shared/PaneClose";
import { usePendingAction } from "../../../shared/pending";
import { useAgentName } from "../../../widgets/agents";
import { CliMaintenanceStopped } from "../../../widgets/CliMaintenanceStopped";
import { ProblemText } from "../../../widgets/ProblemText";
import { isWaiting, useReadState } from "../../../widgets/readState";
import { useCliExitGuard } from "../../../widgets/useCliExitGuard";
import { cliUpdateMessages } from "./cli-update-messages";
import { ManualCommands, useUpdateFailure, useUpdateReason } from "./CliUpdateRecovery";
import { messages } from "./messages";
import "./CliUpdateRecovery.css";

/** A menu check has no conversation callback, including on focus or after a manual update. */
export function CliReleaseCheck({ agent, onClose }: { agent: string; onClose: () => void }) {
  const api = useApi();
  const client = useQueryClient();
  const t = useMessages(cliUpdateMessages);
  const common = useMessages(messages);
  const name = useAgentName()(agent);
  const query = useQuery(cliReleaseQuery(api, agent));
  const read = useReadState(query);
  const plan = read.kind === "ready" ? read.data : null;
  const fresh = query.isSuccess && !query.isFetching;
  const [manual, setManual] = useState(false);
  const manualId = useId();
  const [result, setResult] = useState<CliUpdateResult | null>(null);
  const [error, setError] = useState<unknown>();
  const { blockedError, recordFailure } = useCliExitGuard([query.error, error]);
  const reason = useUpdateReason(plan);
  const failure = useUpdateFailure(result);
  const check = plan?.check;
  const canUpdate =
    fresh && check?.available && plan?.automatic && plan.plan_id && !plan.blocked && !result && !error;
  const update = usePendingAction(async () => {
    if (!canUpdate || !plan?.plan_id || blockedError !== undefined) return;
    try {
      const response = await api.chatUpdateCli(agent, plan.plan_id);
      setResult(response);
      if (!response.failure) void client.invalidateQueries({ queryKey: chatKeys.capabilities });
    } catch (cause) {
      setError(recordFailure(cause));
    }
  });
  const retry = usePendingAction(async () => {
    const next = await query.refetch();
    if (next.isSuccess) {
      setError(undefined);
      setResult(null);
    }
  });
  if (blockedError !== undefined)
    return (
      <section className="chat-recovery" role="status">
        <CliMaintenanceStopped error={blockedError} />
      </section>
    );
  const updated = result && !result.failure && result.version;
  if (updated || (fresh && check && !check.available && !result && !error)) {
    return (
      <div className="cli-release-result" role="status">
        <Icon>
          <circle cx="12" cy="12" r="9" />
          <path d="m8 12 3 3 5-6" />
        </Icon>
        <strong>
          {updated
            ? t.updated(name, updated)
            : check?.current === check?.latest
              ? t.current(name)
              : t.ahead(name)}
        </strong>
        {!updated && check && <span>{t.version(check.current)}</span>}
        <PaneClose label={t.close} onClose={onClose} />
      </div>
    );
  }
  const showManual = !!plan?.commands.length && !canUpdate && !plan.blocked;
  const failed = !!result || !!error;
  return (
    <section className="chat-recovery" role="status">
      <h3>{canUpdate ? t.available(name) : t.checkTitle(name)}</h3>
      {isWaiting(read) ? (
        <p>{t.looking}</p>
      ) : query.isError ? (
        <ProblemText role="alert" detail={errorDetail(query.error)}>
          {t.noRelease}
        </ProblemText>
      ) : failed ? (
        <ProblemText role="alert" detail={result?.detail ?? errorDetail(error)}>
          {result && (!result.failure || result.failure === "verification_failed") ? t.notVerified : failure}
        </ProblemText>
      ) : canUpdate && check ? (
        <>
          <p className="cli-release-versions">
            {check.current} → {check.latest}
          </p>
          {plan?.commands[0] && <p>{t.scope(name, plan.commands[0].method)}</p>}
          {update.pending && <p>{t.updating}</p>}
        </>
      ) : plan?.reason || plan?.blocked ? (
        <p>{reason}</p>
      ) : (
        <ProblemText role="alert" detail={errorDetail(query.error)}>
          {t.noRelease}
        </ProblemText>
      )}
      <div className="chat-recovery-actions">
        <Button variant="ghost" disabled={update.pending} onClick={onClose}>
          {common.cancel}
        </Button>
        {canUpdate && (
          <Button variant="primary" pending={update.pending} onClick={update.start}>
            {t.requestTitle(name)}
          </Button>
        )}
        {showManual && (
          <Button
            variant="secondary"
            aria-expanded={manual}
            aria-controls={manualId}
            onClick={() => setManual(!manual)}
          >
            {manual ? t.hideManual : plan.automatic ? t.manual : t.showManual}
          </Button>
        )}
        {!canUpdate && !isWaiting(read) && (
          <Button variant="primary" pending={retry.pending || query.isFetching} onClick={retry.start}>
            {t.retryCheck}
          </Button>
        )}
      </div>
      {manual && showManual && <ManualCommands id={manualId} plan={plan} standalone />}
    </section>
  );
}
