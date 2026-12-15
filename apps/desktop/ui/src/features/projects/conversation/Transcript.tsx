import { type Occurrence, useReadingBookmark, useOccurrence, type Questions } from "./reading";
import type { useConversationFind } from "./ConversationFind";
import { Button } from "../../../shared/Button";
import type { ChatDetail } from "../../../api";
import { memo, useCallback, useEffect, useMemo, useRef, useState, type PointerEvent } from "react";

import type { Artifact, ChatEntry, ChatFileScope } from "../../../api";
import { useMessages } from "../../../lib/i18n";
import { useAgentName } from "../../../widgets/agents";
import { useViewedWhileOpen } from "../../../widgets/attention";
import { RenderBoundary } from "../../../shared/RenderBoundary";
import { Icon } from "../../../shared/Icon";
import { useCalendarDay } from "../../../lib/calendarDay";
import { MessageDay } from "../../../shared/MessageDay";
import { transcriptDates } from "./transcriptDates";
import { MessageTime } from "../../../shared/MessageTime";
import type { FileScope } from "./FileActions";
import { ArtifactCard } from "./ArtifactCard";
import { EntryBody } from "./EntryBody";
import { messages } from "./messages";
import { workBatchStarts } from "./workBatches";
import { toolLabel, workSummary, writeLabel } from "./toolPresentation";
import { artifactRowId, projectTranscript, writeNotice, type TranscriptMode } from "./transcriptRows";
import { TurnChanges } from "./TurnChanges";
import { useTranscriptVirtualizer } from "./useTranscriptVirtualizer";
import { useExpandedEntries, useToolDisclosures } from "./useExpandedEntries";
import { useFileReferencePreview } from "./useFileReferencePreview";
import { TranscriptJump } from "./TranscriptJump";
import "./WorkProcess.css";

interface TranscriptProps {
  entries: ChatEntry[];
  agent: string;
  mode: TranscriptMode;
  streamingEntryId?: string | null;
  ongoing: boolean;
  loadDetail: (id: string, expectedRevision?: string) => Promise<ChatDetail>;
  files: FileScope;
  referenceScope?: ChatFileScope;
  find?: ReturnType<typeof useConversationFind>;
  questions?: Questions;
  match?: string;
  sourceId?: string;
  artifactPath?: string;
  findRevision?: number;
  artifacts?: Artifact[];
  onPreview?: (path: string) => void;
}

/**
 * A conversation as the design draws it: a timeline of what was said, the user's words larger and
 * brighter than the agent's, each with its time; tool calls folded into one grey line that opens to
 * their output; and a card for each artifact at the point it was last written.
 */
export function Transcript({
  entries,
  agent,
  mode,
  streamingEntryId = null,
  ongoing,
  loadDetail,
  files,
  referenceScope,
  match,
  find,
  questions,
  sourceId,
  artifactPath,
  findRevision,
  artifacts,
  onPreview,
}: TranscriptProps) {
  const t = useMessages(messages);
  const scroll = useRef<HTMLDivElement>(null);
  const references = useFileReferencePreview(referenceScope, scroll);
  useViewedWhileOpen(files.branchId === undefined && files.sessionId !== "" ? files : null, scroll);
  const [openRuns, toggleRun, setRuns] = useExpandedEntries();
  const tools = useToolDisclosures();
  const nested = useToolDisclosures();
  const visible = useTranscriptRows(
    { entries, artifacts, mode, ongoing, match, artifactPath, sourceId },
    tools.pinned,
    openRuns,
  );
  const targetId = sourceId && artifactPath ? artifactRowId(artifactPath) : sourceId;
  const virtual = useTranscriptVirtualizer(scroll, visible, {
    mode,
    runtime: files.runtimeId,
    match,
    sourceId: targetId,
    findRevision,
  });
  const fallback = useOccurrence(scroll, find, virtual.cancelNavigation);
  useReadingBookmark(questions, scroll, virtual, mode, () => {
    setRuns(openRuns);
    tools.restore();
    nested.restore();
  });
  const { highlighted: highlightedSource, measureHighlighted } = useSourceHighlight(
    targetId,
    virtual.rows.some((row) => row.key === targetId),
    virtual.measure,
  );
  return (
    <div className="transcript-viewport">
      {fallback && <SourceMatch hit={fallback} length={find?.input.trim().length ?? 0} />}
      {virtual.showJump && !match && <TranscriptJump scroll={scroll} jump={virtual.scrollToEnd} />}
      <div
        className="transcript board-scroll"
        ref={scroll}
        role="group"
        aria-label={t.transcript}
        tabIndex={0}
        {...readerEvents(virtual)}
      >
        {virtual.entries.length === 0 ? (
          <p className="transcript-empty">{t.noMessages}</p>
        ) : (
          <div
            className="transcript-line"
            data-mine={mode === "mine" || undefined}
            style={{ height: virtual.total }}
          >
            {virtual.rows
              .filter((row) => row.index < virtual.entries.length)
              .map((row) => {
                const item = virtual.entries[row.index]!;
                return (
                  <div
                    key={row.key}
                    ref={item.id === highlightedSource ? measureHighlighted : virtual.measure}
                    data-index={row.index}
                    data-find-match={item.id === match || undefined}
                    data-prompt-target={(!artifactPath && item.id === highlightedSource) || undefined}
                    aria-current={item.id === (match ?? highlightedSource) ? "true" : undefined}
                    className="transcript-row"
                    style={{ transform: `translateY(${row.start}px)` }}
                  >
                    {item.dayAt !== undefined && <MessageDay at={item.dayAt} />}
                    {item.toolRun ? (
                      <details
                        className="message-tool tool-run"
                        open={openRuns.has(item.id)}
                        onToggle={(event) => toggleRun(item.id, event.currentTarget.open)}
                      >
                        <summary>
                          <Chevron />
                          <span className="work-process-label">{t.workProcess}</span>
                          <span className="message-tool-label">{workSummary(item.entries, t)}</span>
                          <RecoveredFailures entries={item.entries} />
                        </summary>
                        {openRuns.has(item.id) && (
                          <div className="tool-run-entries">
                            {workEntries(
                              item.entries,
                              {
                                agent,
                                running: false,
                                disclosures: nested,
                                ongoing,
                                loadDetail,
                                files,
                                onOpenReference: references.open,
                              },
                              item.entryImages,
                            )}
                          </div>
                        )}
                      </details>
                    ) : item.entries.length === 1 ? (
                      <SafeEntry
                        entry={item.entries[0]!}
                        reply={find?.open ? undefined : questions?.reply(item.id)}
                        images={item.images}
                        agent={agent}
                        running={item.entries[0]!.id === streamingEntryId}
                        ongoing={ongoing}
                        loadDetail={loadDetail}
                        files={files}
                        onOpenReference={references.open}
                        disclosures={tools}
                      />
                    ) : null}
                    {item.artifacts.map((artifact) => (
                      <ArtifactCard
                        key={artifact.path}
                        artifact={artifact}
                        onPreview={onPreview}
                        highlighted={artifact.path === artifactPath && item.id === highlightedSource}
                      />
                    ))}
                    {item.review && <TurnChanges scope={files} tools={item.review} load={loadDetail} />}
                  </div>
                );
              })}
          </div>
        )}
      </div>
      {references.preview}
    </div>
  );
}

function useTranscriptRows(
  {
    entries,
    artifacts,
    mode,
    ongoing,
    match,
    artifactPath,
    sourceId,
  }: Pick<
    TranscriptProps,
    "entries" | "artifacts" | "mode" | "ongoing" | "match" | "artifactPath" | "sourceId"
  >,
  openTools: ReadonlySet<string>,
  openRuns: ReadonlySet<string>,
) {
  useCalendarDay();
  const timeZone = new Intl.DateTimeFormat().resolvedOptions().timeZone;
  return useMemo(
    () =>
      transcriptDates(
        projectTranscript(
          entries,
          artifacts ?? [],
          mode,
          ongoing,
          match ?? sourceId,
          openTools,
          openRuns,
          artifactPath,
          timeZone,
        ),
        timeZone,
      ),
    [entries, artifacts, mode, ongoing, match, openTools, openRuns, artifactPath, sourceId, timeZone],
  );
}

function useSourceHighlight(
  id: string | undefined,
  drawn: boolean,
  measure: (row: HTMLDivElement | null) => void,
) {
  const [pulse, setPulse] = useState<{ id: string; done: boolean }>();
  const startedAt = useRef<{ id: string; time: number }>(null);
  if (id && drawn && pulse?.id !== id) setPulse({ id, done: false });
  const highlighted = pulse?.id === id && !pulse?.done ? id : undefined;
  const measureHighlighted = useCallback(
    (row: HTMLDivElement | null) => {
      if (row && highlighted) {
        const now = performance.now();
        if (startedAt.current?.id !== highlighted) startedAt.current = { id: highlighted, time: now };
        // A virtual row returns at the same point in the pulse even when its node was removed.
        row.style.setProperty("--source-pulse-delay", `${startedAt.current.time - now}ms`);
      }
      measure(row);
    },
    [highlighted, measure],
  );
  useEffect(() => {
    if (!highlighted) return;
    const start = startedAt.current;
    const elapsed = start?.id === highlighted ? performance.now() - start.time : 0;
    const remaining = Math.max(0, 3000 - elapsed);
    const timer = window.setTimeout(() => setPulse({ id: highlighted, done: true }), remaining);
    return () => window.clearTimeout(timer);
  }, [highlighted]);
  return { highlighted, measureHighlighted };
}

function Chevron() {
  return (
    <Icon size={10} stroke={2.2}>
      <path d="M9 6l6 6-6 6" />
    </Icon>
  );
}

function SafeEntry(props: Parameters<typeof Entry>[0]) {
  const { files, entry } = props;
  return (
    <RenderBoundary
      scope="entry"
      resetKey={JSON.stringify([files.agent, files.sessionId, files.runtimeId, files.branchId, entry.id])}
    >
      <Entry {...props} />
    </RenderBoundary>
  );
}

const Entry = memo(function Entry({
  entry,
  images,
  agent,
  running,
  ongoing,
  loadDetail,
  files,
  disclosures,
  onOpenReference,
  inWork,
  reply,
}: {
  entry: ChatEntry;
  images?: ChatEntry[];
  agent: string;
  running: boolean;
  ongoing: boolean;
  loadDetail: (id: string, expectedRevision?: string) => Promise<ChatDetail>;
  files: FileScope;
  disclosures: ReturnType<typeof useToolDisclosures>;
  onOpenReference?: NonNullable<ReturnType<typeof useFileReferencePreview>["open"]>;
  /** Inside the work log a failure was already moved past, so it starts as one line. */
  inWork?: boolean;
  reply?: () => void;
}) {
  const t = useMessages(messages);
  const agentName = useAgentName();
  const author = entry.kind === "image" ? entry.image?.sender : entry.kind;
  const failedOpen = entry.status === "failed" && !inWork;
  const toolOpen = disclosures.choices.get(entry.id) ?? failedOpen;
  if (author === "user" || author === "assistant") {
    const user = author === "user";
    return (
      <article className="message" data-sender={user ? "user" : "agent"} data-agent={agent}>
        <span className="message-dot" aria-hidden="true" />
        <EntryBody
          entry={entry}
          images={images}
          running={running}
          ongoing={ongoing}
          loadDetail={loadDetail}
          files={files}
          onOpenReference={onOpenReference}
          heading={
            <>
              <span className="message-name">
                {user ? (files.branchId ? t.branchInput : t.user) : agentName(agent)}
              </span>
              <MessageTime clockOnly at={entry.at} className="message-time" />
            </>
          }
        />
        {reply && (
          <Button small data-reply="" variant="ghost" onClick={reply}>
            {t.viewReply}
          </Button>
        )}
      </article>
    );
  }
  // The summary shows the outcome even when the output is folded away.
  // Text the user did not write is named by what it is, not by its own first line, which reads
  // like a heading.
  const named = entry.kind === "context" || entry.kind === "task";
  const noticeTitle = entry.notice ? entryNoticeTitle(entry.notice, t) : null;
  const summary =
    noticeTitle ??
    (named
      ? t[entry.kind]
      : entry.kind === "tool"
        ? toolLabel(entry, t)
        : writeNotice(entry)
          ? writeLabel(entry, t)
          : entry.title || firstLine(entry.text) || t[entry.kind]);
  const status = entry.kind === "tool" ? t.toolStatus(entry.status) : "";
  return (
    <details
      className="message-tool"
      open={toolOpen}
      onToggle={(event) => {
        if (event.target === event.currentTarget && event.currentTarget.open !== toolOpen)
          disclosures.toggle(entry.id, event.currentTarget.open);
      }}
      data-failed={entry.status === "failed" || undefined}
    >
      <summary>
        <Chevron />
        <span className="message-tool-label">{summary}</span>
        {status && <span className="message-tool-status"> · {status}</span>}
      </summary>
      <EntryBody
        entry={entry}
        images={images}
        imagesVisible={toolOpen}
        running={running}
        ongoing={ongoing}
        loadDetail={loadDetail}
        files={files}
      />
    </details>
  );
});

function transcriptPointerDown(
  event: PointerEvent<HTMLDivElement>,
  virtual: Pick<ReturnType<typeof useTranscriptVirtualizer>, "cancelNavigation" | "readerInput">,
) {
  virtual.cancelNavigation();
  // Native scrollbars target the scroll container, including overlays inside clientWidth.
  // Text and controls target descendants and may only be clicked or selected.
  if (event.target === event.currentTarget) virtual.readerInput();
}

function firstLine(text: string): string {
  return text.split("\n", 1)[0]!.trim();
}

function workEntries(
  entries: ChatEntry[],
  props: Omit<Parameters<typeof SafeEntry>[0], "entry" | "images">,
  images?: ReadonlyMap<string, ChatEntry[]>,
) {
  const batches = workBatchStarts(entries);
  return entries.flatMap((entry) => [
    batches.has(entry.id) && <WorkBatchHeading key={`batch:${entry.id}`} entries={batches.get(entry.id)!} />,
    <SafeEntry key={`entry:${entry.id}`} entry={entry} images={images?.get(entry.id)} inWork {...props} />,
  ]);
}
function RecoveredFailures({ entries }: { entries: ChatEntry[] }) {
  const t = useMessages(messages);
  const failed = entries.filter((entry) => entry.kind === "tool" && entry.status === "failed").length;
  return failed > 0 && <span className="work-failures"> · {t.recoveredFailures(failed)}</span>;
}
function WorkBatchHeading({ entries }: { entries: ChatEntry[] }) {
  const t = useMessages(messages);
  return (
    <h2 className="work-batch-heading">
      {t.toolBatch} · {workSummary(entries, t)}
    </h2>
  );
}

function entryNoticeTitle(notice: NonNullable<ChatEntry["notice"]>, t: (typeof messages)["en"]): string {
  switch (notice.kind) {
    case "record_too_large":
      return t.recordTooLarge;
  }
  return notice.kind satisfies never;
}

function readerEvents(
  virtual: ReturnType<typeof useTranscriptVirtualizer>,
): React.HTMLAttributes<HTMLDivElement> {
  return {
    onClickCapture: (event) => {
      if (event.target instanceof Element && event.target.closest("summary")) virtual.pauseFollowing();
    },
    onWheel: virtual.readerInput,
    onTouchStart: virtual.cancelNavigation,
    onTouchMove: virtual.readerInput,
    onPointerDown: (event) => transcriptPointerDown(event, virtual),
    onPointerMove: (event) => {
      if (event.buttons !== 0) virtual.readerInput();
    },
    onKeyDown: (event) => {
      if (
        event.target === event.currentTarget &&
        ["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "].includes(event.key)
      ) {
        virtual.readerInput();
      }
    },
  };
}

function SourceMatch({ hit, length }: { hit: Occurrence; length: number }) {
  const end = hit.offset + length;
  return (
    <div className="transcript-source-match">
      <bdi>{hit.text.slice(Math.max(0, hit.offset - 20), hit.offset)}</bdi>
      <mark>{hit.text.slice(hit.offset, end)}</mark>
      {hit.text.slice(end, end + 20)}
    </div>
  );
}
