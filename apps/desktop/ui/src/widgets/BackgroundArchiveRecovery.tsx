import { useState } from "react";
import { errorDetail, failureSentence, useApi, type Api } from "../api";
import { useMessages, useLocale } from "../lib/i18n";
import { Button } from "../shared/Button";
import { Icon } from "../shared/Icon";
import { Spinner } from "../shared/Spinner";
import { usePendingAction, useShownWait } from "../shared/pending";
import { ProblemText } from "./ProblemText";
import { archiveMessages } from "./backgroundArchiveMessages";

type Problem = NonNullable<Awaited<ReturnType<Api["backgroundArchiveSettings"]>>["problem"]>;

export function ArchiveWarning() {
  return (
    <Icon size={14}>
      <path d="M10.3 4.5a2 2 0 0 1 3.4 0l8 14a1.7 1.7 0 0 1-1.5 2.5H3.8a1.7 1.7 0 0 1-1.5-2.5zM12 9v5m0 3v.2" />
    </Icon>
  );
}

function LoginItems({ disabled }: { disabled: boolean }) {
  const api = useApi();
  const t = useMessages(archiveMessages);
  const [error, setError] = useState<unknown>();
  const open = usePendingAction(async () => {
    setError(undefined);
    try {
      await api.openLoginItems();
    } catch (cause) {
      setError(cause);
    }
  });
  const shown = useShownWait(open.pending);
  return (
    <>
      <button
        type="button"
        className="archive-link"
        disabled={disabled}
        aria-busy={open.pending}
        aria-disabled={open.pending}
        onClick={open.start}
      >
        {shown && <Spinner />}
        {t.open}
        <Icon size={12}>
          <path d="M6 18 18 6M7 6h11v11" />
        </Icon>
      </button>
      {error != null && (
        <ProblemText as="span" detail={errorDetail(error)}>
          {t.cannotOpen}
        </ProblemText>
      )}
    </>
  );
}

export function ArchiveProblem({
  problem,
  cleanup = false,
  pending,
  retry,
}: {
  problem: Problem;
  cleanup?: boolean;
  pending: boolean;
  retry: () => void;
}) {
  const t = useMessages(archiveMessages);
  const kind = problem.kind;
  const action = cleanup ? (
    <Button small pending={pending} onClick={retry}>
      {t.retryCleanup}
    </Button>
  ) : kind === "requires_approval" ? (
    <LoginItems disabled={pending} />
  ) : kind === "move_to_applications" ? null : (
    <button type="button" className="archive-link" aria-disabled={pending} onClick={retry}>
      {kind === "not_loaded" ? t.load : kind === "registration_outdated" ? t.update : t.retry}
    </button>
  );
  return (
    <ProblemText
      as="div"
      role="alert"
      className="archive-warning"
      detail={kind === "failed" ? problem.detail : null}
      action={action}
    >
      <ArchiveWarning />
      <span>{cleanup ? t.cleanup : t[kind]}</span>
    </ProblemText>
  );
}

export function BackgroundArchiveRecovery({
  error,
  retry,
  pending,
  choice,
  onChoose,
}: {
  error: unknown;
  retry: ReturnType<typeof usePendingAction>;
  pending: boolean;
  choice: boolean | undefined;
  onChoose: (value: boolean) => void;
}) {
  const t = useMessages(archiveMessages);
  const locale = useLocale();
  const saving = useShownWait(pending);
  const reading = useShownWait(retry.pending);
  return (
    <>
      <div className="archive-row">
        <div className="archive-main">
          <div className="archive-name">{t.readTitle}</div>
          <ProblemText role="alert" className="archive-hint" detail={errorDetail(error)}>
            {failureSentence(t.cannotRead, error, locale)}
          </ProblemText>
        </div>
        <button
          type="button"
          className="archive-read"
          aria-disabled={retry.pending}
          aria-busy={retry.pending}
          disabled={pending}
          onClick={retry.start}
        >
          {reading && <Spinner />}
          {t.readAgain}
        </button>
      </div>
      <div className="archive-extra archive-choices">
        {t.choose}
        {[true, false].map((value) => (
          <button
            key={String(value)}
            type="button"
            className="archive-link"
            disabled={retry.pending || (pending && choice !== value)}
            aria-disabled={pending && choice === value}
            aria-busy={pending && choice === value}
            onClick={() => onChoose(value)}
          >
            {saving && choice === value && <Spinner />}
            {value ? t.enableChoice : t.disableChoice}
          </button>
        ))}
      </div>
    </>
  );
}
