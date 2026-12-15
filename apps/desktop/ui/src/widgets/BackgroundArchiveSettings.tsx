import { type ReactNode, type Ref, useEffect, useId, useRef, useState } from "react";
import { useMutationState, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type Api, useApi, errorDetail, failureSentence } from "../api";
import { useLocale, useMessages } from "../lib/i18n";
import { isMac } from "../lib/platform";
import { backgroundArchiveKeys, backgroundArchiveQuery } from "../queries/background-archive";
import { Icon } from "../shared/Icon";
import { Spinner } from "../shared/Spinner";
import { usePendingAction, useShownWait } from "../shared/pending";
import { SkeletonRows } from "../shared/states";
import { ProblemText } from "./ProblemText";
import { useReadView } from "./ReadView";
import { ArchiveProblem, ArchiveWarning, BackgroundArchiveRecovery } from "./BackgroundArchiveRecovery";
import { archiveMessages } from "./backgroundArchiveMessages";
import "./BackgroundArchive.css";

type ArchiveData = Awaited<ReturnType<Api["backgroundArchiveSettings"]>>;

function useArchive() {
  const api = useApi();
  const client = useQueryClient();
  const query = useQuery(backgroundArchiveQuery(api));
  const key = backgroundArchiveKeys.settings;
  // With no cached data, both window focus and manual retries clear the query error
  // while fetching. Keep the last failure mounted until a read actually succeeds.
  const [lastFailure, setLastFailure] = useState<{ error: unknown } | null>(null);
  if (query.isError && (!lastFailure || !Object.is(lastFailure.error, query.error))) {
    setLastFailure({ error: query.error });
  } else if (query.isSuccess && lastFailure) {
    setLastFailure(null);
  }
  const retry = usePendingAction(() => query.refetch());
  useEffect(() => {
    let stop: (() => void) | undefined;
    let cancelled = false;
    void api
      .onWindowFocused(() => void client.invalidateQueries({ queryKey: key }))
      .then((unsubscribe) => {
        if (cancelled) unsubscribe();
        else stop = unsubscribe;
      });
    return () => {
      cancelled = true;
      stop?.();
    };
  }, [api, client, key]);
  const write = useMutation({
    gcTime: Infinity,
    mutationKey: key,
    mutationFn: (enabled: boolean) => api.setBackgroundArchive(enabled),
    onSuccess: async (saved) => {
      await client.cancelQueries({ queryKey: key });
      client.setQueryData(key, saved);
    },
    onError: () => void client.invalidateQueries({ queryKey: key }),
  });
  // A save can outlive onboarding if the user enters Catch and immediately opens Settings.
  const save = useMutationState({
    filters: { mutationKey: key },
    select: ({ state }) => ({
      pending: state.status === "pending",
      isError: state.status === "error",
      error: state.error,
      variables: state.variables as boolean,
    }),
  }).at(-1);
  function choose(enabled: boolean) {
    if (client.isMutating({ mutationKey: key })) return;
    // Keep a failure until the next explicit choice, even if Settings opens much later.
    const cache = client.getMutationCache();
    for (const previous of cache.findAll({ mutationKey: key })) cache.remove(previous);
    write.mutate(enabled);
  }
  return { query, retry, failure: lastFailure, save, pending: save?.pending ?? false, choose };
}

function ArchiveDetails() {
  const t = useMessages(archiveMessages);
  return (
    <dl className="archive-extra archive-details">
      <dt>{t.schedule}</dt>
      <dd>{t.scheduleHint}</dd>
      <dt>{t.scope}</dt>
      <dd>{t.scopeHint}</dd>
      <dt>{t.foreground}</dt>
      <dd>{t.foregroundHint}</dd>
      <dt>{t.disable}</dt>
      <dd>{t.disableHint}</dd>
    </dl>
  );
}

function ArchiveRow({
  data,
  pending,
  choose,
  info,
}: {
  data: ArchiveData;
  pending: boolean;
  choose: (enabled: boolean) => void;
  info: ReactNode;
}) {
  const t = useMessages(archiveMessages);
  const hint = useId();
  const switchId = useId();
  const problem = data.problem;
  const saving = useShownWait(pending && (data.enabled || !problem));
  return (
    <>
      <div className="archive-row">
        <div className="archive-main">
          <div className="archive-name">
            <label htmlFor={switchId}>{t.toggle}</label>
            {info}
          </div>
          <div id={hint}>
            {problem && data.enabled ? (
              <ArchiveProblem problem={problem} pending={pending} retry={() => choose(true)} />
            ) : (
              <div className="archive-hint">
                {data.enabled ? t.on : problem ? t.stopped : info ? t.firstHint : t.off}
              </div>
            )}
          </div>
        </div>
        {saving && <Spinner label={t.saving} />}
        <button
          type="button"
          className="archive-switch"
          role="switch"
          id={switchId}
          aria-describedby={hint}
          aria-checked={data.enabled}
          aria-disabled={pending}
          aria-busy={pending}
          onClick={() => choose(!data.enabled)}
        />
      </div>
      {!data.enabled && problem && (
        <div className="archive-extra">
          <ArchiveProblem problem={problem} cleanup pending={pending} retry={() => choose(false)} />
        </div>
      )}
    </>
  );
}

type FirstData = {
  saving?: boolean;
  note: ReactNode;
  action: ReactNode;
  markdown: ReactNode;
  hint: ReactNode;
};
function FirstRunSummary({
  first,
  data,
  saveFailed,
  managing,
  card,
  info,
  manageRef,
  toggleManage,
}: {
  first: FirstData;
  data: ArchiveData | null | undefined;
  saveFailed: boolean;
  managing: boolean;
  card: string;
  info: ReactNode;
  manageRef: Ref<HTMLButtonElement>;
  toggleManage: () => void;
}) {
  const t = useMessages(archiveMessages);
  const issue = data === null || data?.problem != null || saveFailed;
  function summary() {
    if (!data) return t.unknown;
    if (saveFailed) return t.cannotSave;
    if (!data.enabled) return t.stopped;
    return data.problem ? t.failedNote : t.note;
  }
  return (
    <div className="archive-summary" data-open={managing || undefined}>
      {first.note}
      {!managing && (issue || data?.enabled) && (
        <>
          {issue ? (
            <ArchiveWarning />
          ) : (
            <Icon size={14}>
              <circle cx="12" cy="12" r="9.2" />
              <path d="M12 6v6l4 2" />
            </Icon>
          )}
          <span>{summary()}</span>
        </>
      )}
      <button
        type="button"
        ref={manageRef}
        disabled={managing && first.saving}
        className="archive-link"
        aria-expanded={managing}
        aria-controls={managing ? card : undefined}
        onClick={(event) => {
          event.currentTarget.focus({ preventScroll: true });
          toggleManage();
        }}
      >
        {managing ? t.collapse : issue ? t.view : t.manage}
        <Icon size={12}>
          <path d={managing ? "m6 15 6-6 6 6" : "m6 9 6 6 6-6"} />
        </Icon>
      </button>
      {managing && data === null && info}
      {!managing && first.action}
    </div>
  );
}

export function BackgroundArchiveSettings({ firstRun }: { firstRun?: FirstData }) {
  const t = useMessages(archiveMessages);
  const locale = useLocale();
  const { query, retry, failure, save, pending, choose } = useArchive();
  const [managing, setManaging] = useState(false);
  const [details, setDetails] = useState(false);
  const card = useId();
  const infoRef = useRef<HTMLButtonElement>(null);
  const manageRef = useRef<HTMLButtonElement>(null);

  // A failed refresh makes even a cached choice unknown.
  const view = useReadView(
    {
      ...query,
      error: failure?.error,
      isError: failure !== null,
      data: failure ? undefined : query.data,
    },
    {
      title: t.cannotRead,
      reading: firstRun ? null : <SkeletonRows count={1} label={t.reading} />,
    },
  );
  if (!firstRun && !view.ready && !view.failed) return view.shown;
  const hidden = query.data?.available === false || (!view.ready && (!view.failed || (!isMac && firstRun)));
  if (hidden && !firstRun) return null;
  const data = view.ready ? view.data : null;
  const info = (
    <button
      type="button"
      ref={infoRef}
      aria-label={t.info}
      aria-expanded={details}
      className="archive-info"
      onClick={(event) => {
        // WebKit does not focus buttons on pointer activation. Keep Escape inside the disclosure.
        event.currentTarget.focus({ preventScroll: true });
        setDetails(!details);
      }}
    >
      <Icon>
        <circle cx="12" cy="12" r="9" />
        <path d="M12 11v5m0-9v.35" />
      </Icon>
    </button>
  );
  function toggleManage() {
    if (managing && firstRun?.saving) return;
    setManaging(!managing);
    setDetails(false);
  }
  return (
    <section
      className="archive-section"
      data-first={!!firstRun || undefined}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        if (details) {
          setDetails(false);
          infoRef.current?.focus();
        } else if (managing) {
          toggleManage();
          manageRef.current?.focus();
        } else return;
        event.stopPropagation();
      }}
    >
      {firstRun ? (
        <FirstRunSummary
          first={firstRun}
          data={hidden ? undefined : data}
          saveFailed={save?.isError ?? false}
          managing={managing}
          card={card}
          info={info}
          manageRef={manageRef}
          toggleManage={toggleManage}
        />
      ) : (
        <h2 className="archive-heading">
          {t.title}
          {info}
        </h2>
      )}
      {(!firstRun || managing) && (
        <div className="archive-card" id={card}>
          {firstRun?.markdown}
          {!hidden &&
            (!data ? (
              <BackgroundArchiveRecovery
                error={failure?.error}
                retry={retry}
                pending={pending}
                choice={save?.variables}
                onChoose={choose}
              />
            ) : (
              <ArchiveRow data={data} pending={pending} choose={choose} info={firstRun && info} />
            ))}
          {save?.isError && (
            <div className="archive-extra">
              <ProblemText
                role="alert"
                detail={errorDetail(save.error)}
                className="archive-warning"
                action={
                  <button type="button" className="archive-link" onClick={() => choose(save.variables)}>
                    {t.retry}
                  </button>
                }
              >
                {failureSentence(t.cannotSave, save.error, locale)}
              </ProblemText>
            </div>
          )}
          {!hidden && details && <ArchiveDetails />}
        </div>
      )}
      {managing && firstRun && (
        <div className="archive-summary archive-footer">
          {firstRun.hint}
          {firstRun.action}
        </div>
      )}
    </section>
  );
}
