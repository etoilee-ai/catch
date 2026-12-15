import { useMutation, useQuery } from "@tanstack/react-query";

import {
  errorDetail,
  errorMessage,
  useApi,
  type SourceLocation,
  type SyncState,
  failureSentence,
} from "../api";
import { defineMessages, useLocale, useMessages } from "../lib/i18n";
import { sourceLocationsQuery } from "../queries/sources";
import { useAgentName } from "./agents";
import { Button } from "../shared/Button";
import { useOpenPlace } from "../shared/navigation";
import "./FirstRun.css";
import { ProblemText } from "./ProblemText";
import { ReadFailure } from "./SourceSetup";

const messages = defineMessages(
  {
    reading: "正在找你的对话",
    readingHint: "第一次打开时，Catch 会把这些位置里的会话记录读一遍；读到的项目会马上显示，不用等全部读完。",
    progress: (done: number, total: number) => `已读 ${done}/${total} 个文件`,
    progressLabel: "导入进度",
    nothing: "还没有找到对话",
    nothingHere: (agents: string) =>
      `这台电脑上还没有 ${agents} 的会话记录。装好其中一个并开始一次对话，它会自动出现在这里，不用重新打开 Catch。`,
    nothingYet: (agents: string) => `这些位置里还没有对话。在 ${agents} 里开始一次对话，它会自动出现在这里。`,
    cannotLook: "有的位置 Catch 读不到，点它旁边的「详情」可以看原因。处理好之后点「重新检查」。",
    or: " 或 ",
    places: "Catch 读取的位置",
    found: "找到了",
    notFound: "这台电脑上没有",
    checkAgain: "重新检查",
    sourceSettings: "在设置中选择会话位置",
    readOnly: "Catch 只读取这些位置，不会改动里面的任何文件。",
    cannotReadPlaces: "读不到 Catch 要读取的位置",
    retry: "重试",
  },
  {
    reading: "Finding your conversations",
    readingHint:
      "The first time it opens, Catch reads the session records in these places. Projects show as soon as they are read; there is no need to wait for all of them.",
    progress: (done, total) => `${done} of ${total} files read`,
    progressLabel: "Import progress",
    nothing: "No conversations found yet",
    nothingHere: (agents) =>
      `There are no ${agents} session records on this computer yet. Install one and start a conversation: it will appear here without reopening Catch.`,
    nothingYet: (agents) =>
      `These places hold no conversations yet. Start one in ${agents} and it will appear here.`,
    cannotLook:
      "Catch can't read some of these places; Details next to each says why. Fix it, then check again.",
    or: " or ",
    places: "Where Catch reads",
    found: "Found",
    notFound: "Not on this computer",
    checkAgain: "Check again",
    sourceSettings: "Choose session location in Settings",
    readOnly: "Catch only reads these places and never changes anything in them.",
    cannotReadPlaces: "Can't tell where Catch reads",
    retry: "Retry",
  },
);

/** How a place stands; an unreadable one keeps the system's words in 「详情」. */
function PlaceStatus({ status }: { status: SourceLocation["status"] }) {
  const t = useMessages(messages);
  switch (status.kind) {
    case "found":
      return <span className="first-run-found">{t.found}</span>;
    case "missing":
      return <span className="first-run-missing">{t.notFound}</span>;
    case "unreadable":
      return (
        <ReadFailure
          failure={{
            problem: { code: "system", detail: status.reason },
            permission_denied: status.permission_denied,
          }}
          className="first-run-unreadable"
        />
      );
  }
}

/**
 * Where Catch reads and how each place stands, with the way to check again when one cannot be read
 * or the last read missed files: `incomplete` makes checking again read the agents' files again too.
 */
export function SourcePlaces({ incomplete = false }: { incomplete?: boolean }) {
  const api = useApi();
  const t = useMessages(messages);
  const locale = useLocale();
  const agentName = useAgentName();
  const locations = useQuery(sourceLocationsQuery(api));
  const recheck = useMutation({
    mutationFn: async () => {
      await locations.refetch();
      // Checking directory metadata alone cannot recover a session file that failed to import.
      if (incomplete) await api.retrySync();
    },
  });
  const places = locations.data ?? [];
  const unreadable = places.some((place) => place.status.kind === "unreadable");
  return (
    <>
      {locations.isError && (
        <ProblemText
          as="div"
          className="first-run-problem"
          role="alert"
          detail={errorDetail(locations.error)}
          action={
            <Button onClick={() => locations.refetch()} pending={locations.isFetching}>
              {t.retry}
            </Button>
          }
        >
          <span>{failureSentence(t.cannotReadPlaces, locations.error, locale)}</span>
        </ProblemText>
      )}
      {places.length > 0 && (
        <>
          <ul className="first-run-places" aria-label={t.places}>
            {places.map((place) => (
              <li key={place.path} className="first-run-place">
                <span className="first-run-agent">{agentName(place.agent)}</span>
                <span className="first-run-path">{place.path}</span>
                <PlaceStatus status={place.status} />
              </li>
            ))}
          </ul>
          {(unreadable || incomplete) && (
            <div className="first-run-check-again">
              <Button onClick={() => recheck.mutate()} pending={locations.isFetching || recheck.isPending}>
                {t.checkAgain}
              </Button>
              {recheck.isError && (
                <ProblemText className="first-run-problem" role="alert" detail={errorDetail(recheck.error)}>
                  {errorMessage(recheck.error, locale)}
                </ProblemText>
              )}
            </div>
          )}
          <p className="first-run-note">{t.readOnly}</p>
        </>
      )}
    </>
  );
}

/**
 * What a page shows for the read it is about (`useReadView`) until the first sync has read
 * something: where Catch reads and how far it got; and, when a finished sync missed sources, what it
 * could and could not read in place of the read's failure.
 */
export function firstRunViews(sync: SyncState | undefined) {
  return {
    firstSync: <FirstRun phase="reading" progress={sync?.state === "importing" ? sync : undefined} />,
    incomplete: sync?.state === "synced_with_errors" ? <FirstRun phase="incomplete" /> : undefined,
  };
}

/** Where Catch reads before any projects are visible, with progress or source recovery. */
export function FirstRun({
  phase,
  progress,
}: {
  phase: "reading" | "incomplete" | "empty";
  progress?: { done: number; total: number };
}) {
  const api = useApi();
  const t = useMessages(messages);
  const agentName = useAgentName();
  const locations = useQuery(sourceLocationsQuery(api));
  const open = useOpenPlace();
  const reading = phase === "reading";
  const incomplete = phase === "incomplete";
  const places = locations.data ?? [];
  const agents = [...new Set(places.map((place) => agentName(place.agent)))].join(t.or);
  const unreadable = places.some((place) => place.status.kind === "unreadable");
  const title = reading ? t.reading : incomplete ? t.places : t.nothing;
  // An unreadable source may hold sessions, even when another source is empty.
  const hint = reading
    ? t.readingHint
    : unreadable
      ? t.cannotLook
      : incomplete
        ? null
        : places.some((place) => place.status.kind === "found")
          ? t.nothingYet(agents)
          : t.nothingHere(agents);
  return (
    <section className="first-run" aria-labelledby="first-run-title" aria-busy={reading}>
      <h1 id="first-run-title" className="first-run-title">
        {title}
      </h1>
      {hint !== null && (reading || locations.isSuccess) && <p className="first-run-hint">{hint}</p>}
      {reading && progress !== undefined && progress.total > 0 && (
        <div className="first-run-progress">
          <progress aria-label={t.progressLabel} value={progress.done} max={progress.total} />
          <span>{t.progress(progress.done, progress.total)}</span>
        </div>
      )}
      {phase === "empty" && open && (
        <div className="first-run-check-again">
          <Button onClick={() => open({ page: "settings", section: "sources" })}>{t.sourceSettings}</Button>
        </div>
      )}
      <SourcePlaces incomplete={incomplete} />
    </section>
  );
}
