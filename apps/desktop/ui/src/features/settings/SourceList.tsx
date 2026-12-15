import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";

import {
  errorDetail,
  errorMessage,
  useApi,
  type SourceHealth,
  type SourceLocation,
  type SyncState,
} from "../../api";
import { formatRecency, isJustNow } from "../../lib/format";
import { useLocale, useMessages, type Locale } from "../../lib/i18n";
import { useNow } from "../../lib/now";
import { useAgentName } from "../../widgets/agents";
import { Button } from "../../shared/Button";
import { AgentDot } from "../../shared/marks";
import { useShortPath } from "../../widgets/paths";
import { AccessSteps, ReadFailure, SourceDirectoryControls } from "../../widgets/SourceSetup";
import { SkeletonRows } from "../../shared/states";
import { ProblemText } from "../../widgets/ProblemText";
import { Diagnostics } from "./Diagnostics";
import { messages } from "./messages";
import { SettingsProblem } from "./SettingsProblem";
import { syncStateQuery } from "../../queries/app";
import { sourceHealthQuery, sourceLocationsQuery } from "../../queries/sources";
import { useReadView } from "../../widgets/ReadView";

/**
 * Each built-in agent's sources (PRD FR-07, FR-08), one row each as the design draws them: where it
 * keeps its sessions, how many Catch holds and when it last read them all. Records it could not read
 * open the States board's card, with a retry and the diagnostics to copy; `openAgent`'s starts open.
 */
export function SourceList({ openAgent }: { openAgent?: string }) {
  const api = useApi();
  const t = useMessages(messages);
  const health = useQuery(sourceHealthQuery(api));
  const locations = useQuery(sourceLocationsQuery(api));
  const syncing = reading(useQuery(syncStateQuery(api)).data);
  const [opened, setOpened] = useState<string | null>(openAgent ?? null);
  const [diagnostics, setDiagnostics] = useState(false);
  const diagnosticsText = diagnostics && <Diagnostics onClose={() => setDiagnostics(false)} />;
  const view = useReadView(health, {
    title: t.cannotReadSources,
    reading: <SkeletonRows count={2} label={t.readingSources} />,
  });
  const open = view.ready
    ? view.data.find((source) => source.agent === opened && source.unreadable.length > 0)
    : undefined;
  const heading = (
    <div className="settings-heading">
      <h2 className="settings-subtitle">{t.agents}</h2>
      {/* A read failure has its own diagnostics action. Format counts never change the source rows. */}
      {!open && (view.ready || view.failed) && (
        <button
          type="button"
          className="settings-link"
          aria-expanded={diagnostics}
          onClick={() => setDiagnostics(!diagnostics)}
        >
          {t.viewDiagnostics}
        </button>
      )}
    </div>
  );
  if (!view.ready) {
    return (
      <>
        {heading}
        {view.shown}
        {view.failed && diagnosticsText}
      </>
    );
  }
  return (
    <>
      {heading}
      {/* A failed refresh keeps the rows last read, so say they may be out of date and why. */}
      {health.isError && (
        <SettingsProblem read failed={t.cannotRefreshSources} error={health.error}>
          <Button onClick={() => health.refetch()} pending={health.isFetching}>
            {t.retry}
          </Button>
        </SettingsProblem>
      )}
      {/* Without them each row would lose its directories silently; rows last read stay shown. */}
      {locations.isError && (
        <SettingsProblem
          read
          failed={locations.data === undefined ? t.cannotReadLocations : t.cannotRefreshLocations}
          error={locations.error}
        >
          <Button onClick={() => locations.refetch()} pending={locations.isFetching}>
            {t.retry}
          </Button>
        </SettingsProblem>
      )}
      <ul className="settings-card" aria-label={t.agents}>
        {view.data.map((source) => (
          <SourceRow
            key={source.agent}
            source={source}
            places={(locations.data ?? []).filter((place) => place.agent === source.agent)}
            syncing={syncing}
            open={open?.agent === source.agent}
            onToggle={() => setOpened(open?.agent === source.agent ? null : source.agent)}
          />
        ))}
      </ul>
      {open !== undefined && <Unreadable source={open} onDiagnostics={() => setDiagnostics(true)} />}
      {diagnosticsText}
    </>
  );
}

function SourceRow({
  source,
  places,
  syncing,
  open,
  onToggle,
}: {
  source: SourceHealth;
  places: SourceLocation[];
  syncing: boolean;
  open: boolean;
  onToggle: () => void;
}) {
  const locale = useLocale();
  const t = useMessages(messages);
  // The sources' health answers nothing new while settings stays open, so the clock alone keeps
  // "N 分钟前" true.
  const now = useNow();
  const agentName = useAgentName();
  const shortPath = useShortPath();
  const held = source.sessions === 0 ? t.noSessionsYet : t.sessions(source.sessions);
  const where = places.map(({ path, status }) =>
    status.kind === "found"
      ? shortPath(path)
      : status.kind === "missing"
        ? t.placeMissing(shortPath(path))
        : t.placeUnreadable(shortPath(path)),
  );
  const reasons = places.flatMap(({ path, status }) =>
    status.kind === "unreadable" ? [`${path}: ${status.reason}`] : [],
  );
  return (
    <li className="settings-row" data-kind="agent">
      <AgentDot agent={source.agent} />
      <div className="settings-row-main">
        <span className="settings-row-name">{agentName(source.agent)}</span>
        {where.length > 0 && (
          <ProblemText as="div" detail={reasons.join("\n")}>
            <code className="settings-path">{where.join("  ·  ")}</code>
          </ProblemText>
        )}
      </div>
      <div className="settings-source-status">
        {source.unreadable.length > 0 && (
          <button
            type="button"
            className="settings-link"
            data-tone="warning"
            aria-expanded={open}
            onClick={onToggle}
          >
            {t.unreadableLink(source.unreadable.length)}
          </button>
        )}
        <span className="settings-meta">{`${held} · ${syncLabel(source, syncing, t, locale, now)}`}</span>
        <SourceDirectoryControls agent={source.agent} inSettings />
      </div>
    </li>
  );
}

/** The States board's 「设置 · 有记录读不了」: which records, that the rest are read, and what to do. */
function Unreadable({ source, onDiagnostics }: { source: SourceHealth; onDiagnostics: () => void }) {
  const api = useApi();
  const t = useMessages(messages);
  const locale = useLocale();
  const agentName = useAgentName();
  const shortPath = useShortPath();
  const retry = useMutation({ mutationFn: () => api.retrySync() });
  return (
    <section className="unreadable" aria-labelledby={`unreadable-${source.agent}`}>
      <h3 id={`unreadable-${source.agent}`} className="unreadable-title">
        <AgentDot agent={source.agent} />
        {t.unreadableTitle(agentName(source.agent), source.unreadable.length)}
      </h3>
      <p className="unreadable-body">{t.unaffected(source.sessions)}</p>
      {/* Each file has its own 「详情」: the reasons differ from file to file. */}
      <ul className="unreadable-files">
        {source.unreadable.map((place) => (
          <li key={place.path}>
            {shortPath(place.path)}
            <ReadFailure failure={place} className="unreadable-cause" />
          </li>
        ))}
      </ul>
      {source.unreadable.some((place) => place.permission_denied) && <AccessSteps />}
      <div className="settings-actions">
        <Button onClick={() => retry.mutate()} pending={retry.isPending}>
          {t.retry}
        </Button>
        <button type="button" className="settings-link" data-tone="accent" onClick={onDiagnostics}>
          {t.viewDiagnostics}
        </button>
      </div>
      {retry.isError && (
        <ProblemText className="settings-problem" role="alert" detail={errorDetail(retry.error)}>
          {errorMessage(retry.error, locale)}
        </ProblemText>
      )}
    </section>
  );
}

/**
 * Whether a sync is reading files, as the rail's card says: the first since Catch started, or one
 * with much to read.
 */
function reading(sync: SyncState | undefined): boolean {
  return sync?.state === "starting" || sync?.state === "importing";
}

/**
 * `last_complete_sync` is when a sync last read every file of the agent, kept across restarts and
 * written by `catch sync` too, so a source without it was never read in full, and one with records
 * the latest sync could not read keeps the time of the last read that got them all, as the design's
 * Codex row does. While a sync reads, the row says so beside that time.
 */
function syncLabel(
  source: SourceHealth,
  syncing: boolean,
  t: (typeof messages)[Locale],
  locale: Locale,
  now: Date,
): string {
  const at = source.last_complete_sync;
  if (at === null) return syncing ? t.syncing : t.notReadInFull;
  const justNow = isJustNow(at, now);
  if (syncing) return t.syncingSince(justNow ? t.justNow : formatRecency(at, locale, now));
  return justNow ? t.syncedJustNow : formatRecency(at, locale, now);
}
