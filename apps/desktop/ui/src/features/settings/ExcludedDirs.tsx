import { useMutation, useMutationState, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { failureSentence, useApi, type Excluded, knownErrorMessage } from "../../api";
import { useLocale, useMessages } from "../../lib/i18n";
import { Button } from "../../shared/Button";
import { useShortPath } from "../../widgets/paths";
import { SkeletonRows } from "../../shared/states";
import { messages } from "./messages";
import { excludedDirsQuery } from "../../queries/sources";
import { useReadView } from "../../widgets/ReadView";
import { SettingsProblem } from "./SettingsProblem";

/** How far adding a directory has got: nothing changes before the user confirms the count. */
type Adding =
  | { step: "idle" }
  | { step: "picking" }
  | { step: "counting"; dir: string }
  | { step: "confirming"; dir: string; count: number; damaged: boolean; copies: number; backups: number }
  | { step: "failed"; problem: string; error: unknown };

/**
 * Changes live in the query client's mutation cache, not in the page: one still running when the
 * user leaves settings shows how it ended, or that it still runs, when they come back.
 */
const excludeKey = ["exclusions", "exclude"];
const includeKey = ["exclusions", "include"];

/** A failed refresh keeps the list last read, so say it may be out of date and why. */
function RefreshProblem({
  error,
  retrying,
  onRetry,
}: {
  error: unknown;
  retrying: boolean;
  onRetry: () => void;
}) {
  const t = useMessages(messages);
  return (
    <SettingsProblem read failed={t.cannotRefreshExcludedDirs} error={error}>
      <Button onClick={onRetry} pending={retrying}>
        {t.retry}
      </Button>
    </SettingsProblem>
  );
}

/**
 * The directories whose sessions Catch does not keep (PRD NFR-09). Excluding one deletes what Catch
 * holds of them, so the user first sees how many sessions that is and that it cannot be undone.
 */
export function ExcludedDirs() {
  const api = useApi();
  const t = useMessages(messages);
  const locale = useLocale();
  const dirs = useQuery(excludedDirsQuery(api));
  const shortPath = useShortPath();
  const queryClient = useQueryClient();
  const [adding, setAdding] = useState<Adding>({ step: "idle" });
  const exclude = useMutation({
    mutationKey: excludeKey,
    mutationFn: (dir: string) => api.excludeDir(dir),
    // However long the user stays away, the outcome waits for them; `forget` alone clears it.
    gcTime: Infinity,
  });
  const latest = useMutationState({
    filters: { mutationKey: excludeKey },
    select: ({ state }) => ({
      status: state.status,
      picked: state.variables as string,
      excluded: state.data as Excluded | undefined,
      error: state.error,
    }),
  }).at(-1);
  const removing = useMutationState({
    filters: { mutationKey: includeKey, status: "pending" },
    select: ({ state }) => state.variables as string,
  }).at(-1);
  /** Drops the finished exclusions `which` picks, so their outcome is no longer shown. */
  const forget = (which: (excluded: Excluded | undefined) => boolean) => {
    const cache = queryClient.getMutationCache();
    for (const mutation of cache.findAll({ mutationKey: excludeKey })) {
      if (mutation.state.status !== "pending" && which(mutation.state.data as Excluded | undefined)) {
        cache.remove(mutation);
      }
    }
  };
  const include = useMutation({
    mutationKey: includeKey,
    mutationFn: (dir: string) => api.includeDir(dir),
    // Saying a directory is no longer read is wrong once it is read again. The list names a
    // directory as stored, as does the exclusion's result.
    onSuccess: (_, dir) => forget((excluded) => excluded?.dir === dir),
  });
  const excludeNow = (dir: string) => {
    forget(() => true);
    exclude.mutate(dir);
  };

  const add = async () => {
    forget(() => true);
    setAdding({ step: "picking" });
    let dir: string | null;
    try {
      dir = await api.pickDirectory(t.pickTitle);
    } catch (err) {
      setAdding({ step: "failed", problem: failureSentence(t.cannotPick, err, locale), error: err });
      return;
    }
    if (dir === null) {
      setAdding({ step: "idle" });
      return;
    }
    setAdding({ step: "counting", dir });
    setAdding(await exclusionPlan(api, dir, t, locale));
  };

  const view = useReadView(dirs, {
    title: t.cannotReadExcludedDirs,
    reading: <SkeletonRows count={1} label={t.readingExcludedDirs} />,
  });
  if (!view.ready) return view.shown;
  // One change at a time: the shell writes them in order, but their answers can arrive in either,
  // and the later one would leave a note that no longer holds.
  const changing =
    latest?.status === "pending"
      ? t.excluding(shortPath(latest.picked))
      : removing === undefined
        ? null
        : t.removing(shortPath(removing));
  const why = changing === null ? undefined : "exclusions-changing";
  const addButton = <AddButton step={adding.step} changing={changing !== null} why={why} onAdd={add} />;
  return (
    <>
      {dirs.isError && (
        <RefreshProblem error={dirs.error} retrying={dirs.isFetching} onRetry={() => dirs.refetch()} />
      )}
      {/* The design draws 添加 at the end of the card's last row, or of its only row when none is
          excluded yet; adding still asks before anything changes. */}
      <ul className="settings-card" aria-label={t.excludedDirs}>
        {view.data.length === 0 ? (
          <li className="settings-row excluded-row">
            <span className="excluded-path settings-row-hint">{t.noExcludedDirs}</span>
            {addButton}
          </li>
        ) : (
          view.data.map((dir, index) => (
            <li key={dir} className="settings-row excluded-row">
              <code className="excluded-path">{shortPath(dir)}</code>
              <button
                type="button"
                className="settings-text-button"
                aria-label={t.removeDir(dir)}
                aria-describedby={why}
                onClick={() => include.mutate(dir)}
                disabled={changing !== null}
              >
                {t.remove}
              </button>
              {index === view.data.length - 1 && addButton}
            </li>
          ))
        )}
      </ul>
      {include.isError && <SettingsProblem failed={t.cannotRemove} error={include.error} />}
      {changing !== null && (
        <p id="exclusions-changing" className="settings-hint" role="status">
          {changing}
        </p>
      )}
      {adding.step === "confirming" ? (
        <div
          className="confirm"
          role="alertdialog"
          aria-labelledby="exclude-title"
          aria-describedby={adding.damaged ? "exclude-body exclude-damaged" : "exclude-body"}
        >
          <p id="exclude-title" className="confirm-title">
            {t.confirmTitle(shortPath(adding.dir))}
          </p>
          <p id="exclude-body" className="confirm-body">
            <span>{t.confirmBody(adding.count)}</span> {t.copyScope(adding.copies, adding.backups)}
          </p>
          {adding.damaged && (
            <p id="exclude-damaged" className="confirm-body">
              {t.confirmDamaged}
            </p>
          )}
          <div className="settings-actions">
            <Button variant="ghost" onClick={() => setAdding({ step: "idle" })}>
              {t.cancel}
            </Button>
            <Button
              variant="tonal"
              aria-describedby={why}
              disabled={changing !== null}
              onClick={() => {
                setAdding({ step: "idle" });
                excludeNow(adding.dir);
              }}
            >
              {t.exclude}
            </Button>
          </div>
        </div>
      ) : (
        (adding.step === "counting" || (latest?.status === "success" && latest.excluded !== undefined)) && (
          <div className="settings-actions">
            {adding.step === "counting" && (
              <span className="settings-note" role="status">
                {t.counting}
              </span>
            )}
            {latest?.status === "success" && latest.excluded !== undefined && (
              <span className="settings-note" role="status">
                {t.excluded(shortPath(latest.excluded.dir), latest.excluded.deleted)}
              </span>
            )}
          </div>
        )
      )}
      {latest?.status === "error" && (
        <SettingsProblem failed={t.cannotExclude(shortPath(latest.picked))} error={latest.error}>
          <Button onClick={() => excludeNow(latest.picked)} disabled={changing !== null}>
            {t.retry}
          </Button>
        </SettingsProblem>
      )}
      {adding.step === "failed" && <SettingsProblem text={adding.problem} error={adding.error} />}
    </>
  );
}

/**
 * 添加: it turns while the folder picker is open and the chosen directory's sessions are counted,
 * and waits while the confirmation is open or another change is written.
 */
function AddButton({
  step,
  changing,
  why,
  onAdd,
}: {
  step: Adding["step"];
  changing: boolean;
  why: string | undefined;
  onAdd: () => Promise<void>;
}) {
  const t = useMessages(messages);
  return (
    <Button
      small
      onClick={() => void onAdd()}
      pending={step === "picking" || step === "counting"}
      disabled={changing || step === "confirming"}
      aria-describedby={why}
    >
      {t.add}
    </Button>
  );
}

async function exclusionPlan(
  api: ReturnType<typeof useApi>,
  dir: string,
  t: typeof messages.zh,
  locale: ReturnType<typeof useLocale>,
): Promise<Adding> {
  const counted = api.conversationsUnder(dir).then(
    (count) => ({ count }),
    (err: unknown) => ({ problem: failureSentence(t.cannotCount, err, locale), error: err }),
  );
  const checked = api.damagedCopiesKept().then(
    (damaged) => ({ damaged }),
    (err: unknown) => ({ problem: t.cannotCheckDamaged(knownErrorMessage(err, locale)), error: err }),
  );
  const scope = api.localData("markdown", dir).catch((error: unknown) => ({ error }));
  const [count, damaged, plan] = await Promise.all([counted, checked, scope]);
  if ("problem" in count) {
    return { step: "failed", ...count };
  }
  if ("problem" in damaged) {
    return { step: "failed", ...damaged };
  }
  if ("error" in plan) {
    return {
      step: "failed",
      problem: failureSentence(t.cannotCount, plan.error, locale),
      error: plan.error,
    };
  }
  return {
    step: "confirming",
    dir,
    copies: plan.unchanged,
    backups: plan.backups,
    count: count.count,
    damaged: damaged.damaged,
  };
}
