import { useQuery } from "@tanstack/react-query";
import { useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useApi, errorDetail, failureSentence, type ArtifactChange, type ArtifactWrite } from "../api";
import { useCalendarDay } from "../lib/calendarDay";
import { useLocale, useMessages, defineMessages } from "../lib/i18n";
import { calendarDate, localClock, localDay } from "../lib/dateTime";
import { changeExcerpt } from "./changeExcerpt";
import { formatMessageTime } from "../lib/messageTime";
import { artifactChangesQuery } from "../queries/artifacts";
import { Button } from "../shared/Button";
import { Icon } from "../shared/Icon";
import { Spinner } from "../shared/Spinner";
import { SkeletonRows } from "../shared/states";
import { ProblemText } from "./ProblemText";
import { useReadState } from "./readState";
import { AfterSync } from "./SyncFailure";
import "./ArtifactChanges.css";

const messages = defineMessages(
  {
    created: "创建",
    modified: "修改",
    moved: "移动",
    noTitle: "没有记录对话标题",
    unknownTime: "没有记录时间",
    source: "查看原对话",
    visited: "上次查看",
    reading: "正在读取变更",
    failed: "读不到变更内容",
    retry: "重试",
    unavailable: "没有可预览的变更，可查看原对话",
    empty: "没有文本增删",
    masked: "敏感信息已脱敏",
    clipped: "变更较长，仅显示开头部分",
    changes: "查看变更",
    hide: "收起变更",
    whitespace: "空白行变更",
    request: "当时的提问",
  },
  {
    created: "Created",
    modified: "Modified",
    moved: "Moved",
    noTitle: "No recorded conversation title",
    unknownTime: "No recorded time",
    source: "View conversation",
    visited: "Last viewed",
    reading: "Reading changes",
    failed: "Can't read changes",
    retry: "Retry",
    unavailable: "No preview available. See the conversation.",
    empty: "No text changes",
    masked: "Sensitive information masked",
    clipped: "Showing only the beginning of this long change",
    changes: "View changes",
    hide: "Hide changes",
    whitespace: "Whitespace changes",
    request: "Your request",
  },
);

function keyOf(write: ArtifactWrite | ArtifactChange) {
  return JSON.stringify([write.record_id, write.path]);
}

export type ChangePosition = { visited: string; expanded: string | null; scrollTop: number };
type Props = {
  position: ChangePosition | undefined;
  path: string;
  writes: ArtifactWrite[];
  singleSource: boolean;
  children: ReactNode;
  onOpen: (write: ArtifactWrite, position: ChangePosition) => void;
};
export function ArtifactChanges({ path, writes, singleSource, onOpen, children, position }: Props) {
  const query = useQuery(artifactChangesQuery(useApi(), path));
  const state = useReadState(query);
  const t = useMessages(messages);
  const locale = useLocale();
  const now = useCalendarDay();
  const [expanded, setExpanded] = useState(position?.expanded ?? null);
  const visited = position?.visited;
  const list = useRef<HTMLDivElement>(null);
  const ready = state.kind === "ready";
  useLayoutEffect(() => {
    const element = list.current;
    if (!element || !position) return;
    if (ready) element.scrollTop = position.scrollTop;
    const target = element.querySelector<HTMLButtonElement>("[data-visited] [data-write-source]");
    target?.scrollIntoView?.({ block: "nearest" });
  }, [position, ready]);
  useLayoutEffect(() => {
    if (position)
      list.current
        ?.querySelector<HTMLButtonElement>("[data-visited] [data-write-source]")
        ?.focus({ preventScroll: true });
  }, [position]);
  const patches = new Map(
    state.kind === "ready" ? state.data.map((patch) => [keyOf(patch), patch] as const) : [],
  );
  return (
    <div ref={list} className="artifact-change-list">
      {(state.kind === "reading" || state.kind === "first-sync") && (
        <SkeletonRows count={1} label={t.reading} />
      )}
      {state.kind === "after-sync" && <AfterSync />}
      {state.kind === "failed" && (
        <div className="artifact-change-error">
          <ProblemText role="alert" detail={errorDetail(state.error)}>
            {failureSentence(t.failed, state.error, locale)}
          </ProblemText>
          <Button small variant="ghost" onClick={() => void query.refetch()}>
            {t.retry}
          </Button>
        </div>
      )}
      {state.kind === "ready" && state.refreshing && <Spinner label={t.reading} />}
      {writes.map((write, index) => {
        const previous = writes[index - 1];
        const sameSession = previous?.agent === write.agent && previous.session_id === write.session_id;

        const key = keyOf(write);
        const sameDay =
          write.at !== null && previous?.at != null && localDay(previous.at) === localDay(write.at);
        return (
          <div key={key} className="artifact-change" data-visited={key === visited || undefined}>
            {!sameSession && !singleSource && (
              <strong className="artifact-change-title">{write.title ?? t.noTitle}</strong>
            )}
            {write.prompt && (!sameSession || previous.prompt !== write.prompt) && (
              <div className="artifact-change-request">
                <span>{t.request}</span>
                {write.prompt}
              </div>
            )}
            {write.at !== null && (!sameDay || !sameSession) && (
              <div className="artifact-change-day">{calendarDate(write.at, locale, now)}</div>
            )}
            <ChangeRow
              write={write}
              ready={ready}
              change={patches.get(key)}
              visited={key === visited}
              label={
                (write.at === null ? t.unknownTime : formatMessageTime(write.at, locale, now)) +
                " · " +
                t[write.action]
              }
              expanded={expanded === key}
              toggle={() => setExpanded(expanded === key ? null : key)}
              onJump={() =>
                onOpen(write, { visited: key, expanded, scrollTop: list.current?.scrollTop ?? 0 })
              }
            />
          </div>
        );
      })}
      {children}
    </div>
  );
}

function ChangeRow({
  write,
  ready,
  change,
  visited,
  label,
  onJump,
  expanded,
  toggle,
}: {
  write: ArtifactWrite;
  ready: boolean;
  change?: ArtifactChange | undefined;
  visited: boolean;
  label: string;
  onJump: () => void;
  expanded: boolean;
  toggle: () => void;
}) {
  const t = useMessages(messages);
  const locale = useLocale();

  const expandable = !!change?.hunks.length;
  const open = expandable && expanded;
  const snippet = expandable
    ? changeExcerpt(change) || t.whitespace
    : ready
      ? change
        ? t.empty
        : t.unavailable
      : t[write.action];
  const id = useId();

  const diff = useRef<HTMLDivElement>(null);
  const wasOpen = useRef(expanded);
  useLayoutEffect(() => {
    // A disclosure at the bottom must reveal its first lines, without moving the whole page
    // or overriding the restored position when returning from the conversation.
    const opening = expanded && !wasOpen.current;
    wasOpen.current = expanded;
    const body = diff.current;
    const list = body?.closest(".artifact-change-list");
    const bar = body?.parentElement?.querySelector(".artifact-change-bar");
    if (!opening || !body || !list || !bar) return;
    const frame = list.getBoundingClientRect();
    const overflow = body.getBoundingClientRect().bottom - frame.bottom;
    const room = bar.getBoundingClientRect().top - frame.top;
    // Closing the previous diff can move this row above the viewport.
    list.scrollTop += Math.min(room, Math.max(0, overflow));
  }, [expanded]);

  const content = (
    <>
      <span className="artifact-chevron">
        {expandable && (
          <Icon size={14}>
            <path d={open ? "m5 9 7 7 7-7" : "m9 5 7 7-7 7"} />
          </Icon>
        )}
      </span>
      <span className="artifact-clock">
        {write.at === null ? t.unknownTime : localClock(write.at, locale)}
      </span>
      <span className="artifact-summary" id={id + "-excerpt"}>
        {ready && write.action !== "modified" && <span className="artifact-kind">{t[write.action]}</span>}
        <span>{snippet}</span>
        {visited && <span className="artifact-change-visited">{t.visited}</span>}
      </span>
      {change && (change.added > 0 || change.removed > 0) && (
        <span className="artifact-change-counts">
          {change.added > 0 && <span data-sign="+">+{change.added}</span>}
          {change.removed > 0 && <span data-sign="-">−{change.removed}</span>}
        </span>
      )}
    </>
  );
  return (
    <>
      <div className="artifact-change-bar">
        {expandable ? (
          <button
            className="artifact-change-toggle"
            type="button"
            aria-label={(open ? t.hide : t.changes) + " · " + label}
            aria-expanded={open}
            aria-controls={open ? id : undefined}
            aria-describedby={id + "-excerpt"}
            onClick={toggle}
          >
            {content}
          </button>
        ) : (
          <div className="artifact-change-toggle">{content}</div>
        )}
        <button
          type="button"
          className="artifact-history-source"
          data-write-source=""
          aria-label={t.source + " · " + label}
          title={t.source + " · " + label}
          onClick={onJump}
        >
          <Icon size={16}>
            <path d="M7 17 17 7M7 7h10v10" />
          </Icon>
        </button>
      </div>
      {open && (
        <div ref={diff} id={id} className="artifact-diff">
          {change.hunks.map((lines, i) => (
            <div key={i} className="artifact-diff-hunk">
              {lines.map((line, n) => (
                <div key={n} data-sign={line[0]}>
                  <span>{line[0]}</span>
                  <bdi>{line.slice(1)}</bdi>
                </div>
              ))}
            </div>
          ))}
          {change.truncated && <div className="artifact-change-note">{t.clipped}</div>}
          {change.masked && <div className="artifact-change-note">{t.masked}</div>}

          <button className="artifact-diff-source" type="button" onClick={onJump}>
            {t.source}
            <Icon size={13}>
              <path d="M7 17 17 7M7 7h10v10" />
            </Icon>
          </button>
        </div>
      )}
    </>
  );
}
