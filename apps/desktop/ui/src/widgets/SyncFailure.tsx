import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createContext, useContext, useState } from "react";

import {
  errorDetail,
  errorMessage,
  syncFailureDetail,
  syncFailureDiskFull,
  syncFailureText,
  useApi,
  type CommandError,
  type StoreRecovery,
  type SyncState,
} from "../api";
import { formatTime } from "../lib/format";
import { defineMessages, useLocale, useMessages } from "../lib/i18n";
import { appKeys, syncStateQuery } from "../queries/app";
import { Button } from "../shared/Button";
import { useFirstSentence } from "../shared/firstSentence";
import { DetailsBlock } from "../shared/states";
import "../shared/states.css";
import "./SyncFailure.css";
import { ProblemText, useCopyText } from "./ProblemText";

const messages = defineMessages(
  {
    failed: "暂时无法同步会话",
    impact: "新内容可能暂未显示。",
    impactThen: (advice: string) => `新内容可能暂未显示。${advice}`,
    blocked: "请按技术详情中的指引处理后重新打开 Catch。",
    stopped: "同步没有完成，新内容可能暂未显示。",
    stoppedThen: (advice: string) => `同步没有完成，新内容可能暂未显示。${advice}`,
    stoppedBlocked: "同步没有完成。请按下面的指引处理后重新打开 Catch。",
    recovering: "正在重新同步会话",
    retry: "重试",
    details: "技术详情",
    damaged: "Catch 的数据文件损坏了",
    repairImpact: "可以原地修复：能从自动备份找回的损坏部分会找回，其余数据保持不变，不会回退。",
    restoreImpact: (time: string) =>
      `可以回退到 ${time} 的自动备份。备份之后的对话会从 Agent 的会话文件重新读取，Agent 已删除的部分无法找回。损坏的文件会移到 Catch 数据目录的 damaged 文件夹。`,
    dropped: (count: number) =>
      `有 ${count} 个对话的部分内容在所有备份里也已损坏，会先从 Catch 移除，再从 Agent 的会话文件重新读取；会话文件已被 Agent 删除的无法找回：`,
    droppedList: "会移除的对话",
    repair: "修复",
    repairingTitle: "正在修复数据文件",
    restore: "回退到备份",
    restoringTitle: "正在回退到备份",
    afterSync: "同步恢复后显示",
  },
  {
    failed: "Couldn’t sync conversations",
    impact: "New conversations and updates may be missing.",
    impactThen: (advice) => `New conversations and updates may be missing. ${advice}`,
    blocked: "Follow the instructions in Technical details, then reopen Catch.",
    stopped: "Sync didn’t finish. New conversations and updates may be missing.",
    stoppedThen: (advice) => `Sync didn’t finish. New conversations and updates may be missing. ${advice}`,
    stoppedBlocked: "Sync didn’t finish. Follow the instructions below, then reopen Catch.",
    recovering: "Retrying conversation sync",
    retry: "Retry",
    details: "Technical details",
    damaged: "Catch’s data file is damaged",
    repairImpact:
      "Catch can repair the file in place: damaged parts its automatic backups still hold are copied back, and everything else stays as it is; nothing goes back.",
    restoreImpact: (time: string) =>
      `Catch can go back to its automatic backup from ${time}. Conversations since then are read again from the agents’ session files; anything an agent has deleted can’t be recovered. The damaged files move to the damaged folder in Catch’s data directory.`,
    dropped: (count) =>
      count === 1
        ? "Part of 1 conversation is damaged in every backup too. Catch removes it and reads it again from the agent’s session file; if the agent has deleted that file, it can’t be recovered:"
        : `Parts of ${count} conversations are damaged in every backup too. Catch removes them and reads each again from its agent’s session file; any whose file the agent has deleted can’t be recovered:`,
    droppedList: "Conversations to be removed",
    repair: "Repair",
    repairingTitle: "Repairing the data file",
    restore: "Go back to backup",
    restoringTitle: "Going back to the backup",
    afterSync: "Shown once the sync recovers",
  },
);

type FailedSync = Extract<SyncState, { state: "failed" }>;
export type SyncFailureInfo = Pick<FailedSync, "reason" | "retryable" | "recovery"> & { retrying: boolean };

/**
 * Whether the page shows sync recovery for this read failure. Reads reporting the same classified
 * reason share the sync's recovery view. Any failed read can show an available restore offer.
 */
export function failedWithSync(
  failure: SyncFailureInfo | null,
  readError: unknown,
): failure is SyncFailureInfo {
  if (failure === null) return false;
  const read = readError as CommandError | null;
  return (
    failure.recovery !== null ||
    read?.kind === "sync_failed" ||
    ((read?.kind === "store" || read?.kind === "engine") &&
      failure.reason.code === read.kind &&
      JSON.stringify(read.reason) === JSON.stringify(failure.reason.reason))
  );
}

/**
 * Whether a section's failed read is the sync's to explain while the page shows its recovery. With a
 * restore or repair on offer the archive is damaged, so a read of it that fails is that damage and
 * retrying cannot help; otherwise only a read reporting the same classified reason is.
 */
export function readExplainedBySync(failure: SyncFailureInfo, readError: unknown): boolean {
  const kind = (readError as CommandError | null)?.kind;
  const archiveRead = kind === "store" || kind === "sync_failed";
  return (
    (failure.recovery !== null && archiveRead) || failedWithSync({ ...failure, recovery: null }, readError)
  );
}

/** The sync failure whose recovery a page shows, so each of its sections defers to it. */
export const SyncFailureContext = createContext<SyncFailureInfo | null>(null);

/** Whether a section's failed read is the one the page's sync recovery already explains. */
export function useExplainedBySync(error: unknown): boolean {
  return useSyncExplains()(error);
}

/** `useExplainedBySync` for any read of the section, decided once its read has failed. */
export function useSyncExplains(): (error: unknown) => boolean {
  const failure = useContext(SyncFailureContext);
  return (error) => failure !== null && readExplainedBySync(failure, error);
}

/** What a section shows instead of a read failure the page's sync recovery explains. */
export function AfterSync() {
  return <p className="after-sync">{useMessages(messages).afterSync}</p>;
}

function sameFailure(a: FailedSync, b: FailedSync): boolean {
  const sameReason = JSON.stringify(a.reason) === JSON.stringify(b.reason);
  // A recovery offer is replaced, never edited, so the one shown stays until another is offered.
  return (
    sameReason && a.retryable === b.retryable && JSON.stringify(a.recovery) === JSON.stringify(b.recovery)
  );
}

/** A retry can start before readers stop reporting its original error. */
export function useSyncFailure(sync: SyncState | undefined): SyncFailureInfo | null {
  const [previous, setPrevious] = useState<FailedSync | null>(null);
  if (sync?.state === "failed") {
    if (previous === null || !sameFailure(previous, sync)) setPrevious(sync);
    return { ...sync, retrying: false };
  }
  if (sync?.state === "synced" || sync?.state === "synced_with_errors") {
    if (previous !== null) setPrevious(null);
    return null;
  }
  return previous && { ...previous, retrying: true };
}

/**
 * Whether a sync is under way: what it has not read yet is unknown, and `useSyncFailure` shows it as
 * retrying the failure it follows.
 */
export function syncRunning(sync: SyncState | undefined): boolean {
  return (
    sync !== undefined &&
    sync.state !== "failed" &&
    sync.state !== "synced" &&
    sync.state !== "synced_with_errors"
  );
}

/**
 * Recovery in source settings (`inline`), or in the content area when a failed sync leaves it
 * unreadable (`state`). `opened` is what a control standing in for 「详情」 opens: one sentence with
 * its retry and the failing system's words under it. A recovery offer says in full what it would
 * do whatever the layout, since its consequences come before the button.
 */
export function SyncFailure({
  failure,
  layout = "state",
}: {
  failure: SyncFailureInfo | null;
  layout?: "state" | "inline" | "opened";
}) {
  const api = useApi();
  const copy = useCopyText();
  const t = useMessages(messages);
  const locale = useLocale();
  const queryClient = useQueryClient();
  // The sync shows as starting before the command returns, so a read of the state after it answers
  // the press: the sync it asked for running, or already over.
  const request = (ask: () => Promise<unknown>) => async () => {
    await ask();
    await queryClient.refetchQueries({ queryKey: appKeys.syncState, exact: true });
    return queryClient.getQueryData<SyncState>(appKeys.syncState);
  };
  const retry = useMutation({ mutationFn: request(() => api.retrySync()) });
  const recover = useMutation({ mutationFn: request(() => api.recoverFromBackups()) });
  // Subscribed, so the button stops turning when the sync ends even before the page above redraws;
  // the app already keeps this read fresh.
  const sync = useQuery({ ...syncStateQuery(api), refetchOnMount: false }).data;
  // A button turns only for the sync its own press started, until that sync ends; one started
  // elsewhere it waits out. Until the press is answered, only its answer can end it.
  const [pressed, setPressed] = useState<"asked" | "running" | null>(null);
  const retrying = failure !== null && (failure.retrying || retry.isPending || recover.isPending);
  if (pressed === "running" && !syncRunning(sync)) setPressed(null);
  if (failure === null) return null;
  const press = (mutation: typeof retry) => () => {
    setPressed("asked");
    mutation.mutate(undefined, {
      onSuccess: (state) => setPressed(syncRunning(state) ? "running" : null),
      onError: () => setPressed(null),
    });
  };
  const recovery = failure.recovery;
  const action = recover.isError ? recover : retry;
  // A retry cannot help a full disk until the user frees space, so that step is said here rather
  // than left behind 「技术详情」, with the repair it stopped when it stopped one.
  const diskFull = syncFailureDiskFull(failure.reason);
  const advice = diskFull ? syncFailureText(failure.reason, locale) : null;
  const detail = syncFailureDetail(failure.reason) ?? syncFailureText(failure.reason, locale);
  const small = layout !== "state";
  const retryButton = failure.retryable && (
    <Button small={small} pending={pressed !== null} disabled={retrying} onClick={press(retry)}>
      {t.retry}
    </Button>
  );
  const actionProblem = action.isError && (
    <ProblemText className="state-body" role="alert" detail={errorDetail(action.error)}>
      {errorMessage(action.error, locale)}
    </ProblemText>
  );
  if (layout === "opened" && recovery === null) {
    return (
      <div className="sync-recovery-opened">
        <p className="sync-recovery-sentence">
          <span role={retrying ? "status" : "alert"}>
            {failure.retryable ? (advice === null ? t.stopped : t.stoppedThen(advice)) : t.stoppedBlocked}
          </span>
          {retryButton}
        </p>
        <DetailsBlock detail={detail} onCopy={copy} />
        {actionProblem}
      </div>
    );
  }
  return (
    <div className={layout === "state" ? "state" : "sync-recovery-inline"}>
      <div className="sync-recovery-summary" role={retrying ? "status" : "alert"}>
        {recovery !== null ? (
          <RecoveryOffer recovery={recovery} recovering={retrying} />
        ) : (
          <>
            <p className="state-title">{retrying ? t.recovering : t.failed}</p>
            <ProblemText className="state-body" detail={detail}>
              {failure.retryable ? (advice === null ? t.impact : t.impactThen(advice)) : t.blocked}
            </ProblemText>
          </>
        )}
      </div>
      {recovery !== null ? (
        <Button
          variant="primary"
          small={small}
          pending={pressed !== null}
          disabled={retrying}
          onClick={press(recover)}
        >
          {recovery.restore_at === null ? t.repair : t.restore}
        </Button>
      ) : (
        retryButton
      )}
      {/* A recovery offer says what it would do; the failure behind it stays one disclosure away. */}
      {recovery !== null && (
        <details className="sync-recovery-details">
          <summary>{t.details}</summary>
          <p>{detail}</p>
        </details>
      )}
      {actionProblem}
    </div>
  );
}

/**
 * What recovering the damaged data does: a repair in place keeps everything newer, going back to a
 * backup loses what came after it, and either names the conversations it removes before the user
 * agrees.
 */
function RecoveryOffer({ recovery, recovering }: { recovery: StoreRecovery; recovering: boolean }) {
  const t = useMessages(messages);
  const locale = useLocale();
  const sentence = useFirstSentence();
  const repair = recovery.restore_at === null;
  return (
    <>
      <p className="state-title">{recovering ? (repair ? t.repairingTitle : t.restoringTitle) : t.damaged}</p>
      <p className="state-body">
        {recovery.restore_at === null
          ? t.repairImpact
          : t.restoreImpact(formatTime(recovery.restore_at, locale))}
      </p>
      {recovery.dropped.length > 0 && (
        <>
          <p className="state-body sync-recovery-dropped-note">{t.dropped(recovery.dropped.length)}</p>
          <ul className="sync-recovery-dropped" aria-label={t.droppedList}>
            {recovery.dropped.map((conversation) => (
              <li key={`${conversation.agent}:${conversation.path}`}>
                {conversation.title === null ? conversation.path : sentence(conversation.title)}
              </li>
            ))}
          </ul>
        </>
      )}
    </>
  );
}
