import { useQuery } from "@tanstack/react-query";
import { Activity, useId, useRef, useState, type ReactNode } from "react";

import { useApi, errorDetail, failureSentence, type Artifact, type ArtifactWrite } from "../api";
import { useLocale, useMessages, defineMessages } from "../lib/i18n";
import { artifactHistoryQuery } from "../queries/artifacts";
import { Button } from "../shared/Button";
import { Icon } from "../shared/Icon";
import { useShortcut } from "../shared/keyboard";
import { SkeletonRows } from "../shared/states";
import { useReadState } from "./readState";
import { ArtifactChanges, type ChangePosition } from "./ArtifactChanges";
import { AfterSync } from "./SyncFailure";
import { ProblemText } from "./ProblemText";
import "./ArtifactWriteHistory.css";

const messages = defineMessages(
  {
    preview: "预览",
    info: "记录范围",
    history: "修改记录",
    cannotRead: "读不到这份资料的修改记录",
    reading: "正在读取修改记录",
    retry: "重试",
    counts: (writes: number, conversations: number) => `${writes} 次写入 · ${conversations} 个对话`,
    scope: "仅包含 Agent 写文件工具记录的写入。",
    leftOut: (count: number) => `有 ${count} 个对话已归档或在隐藏的项目中，没有列出。`,
    more: (count: number) => `还有 ${count} 次更早的写入，未列出。`,
  },
  {
    preview: "Preview",
    info: "History details",
    history: "Write history",
    cannotRead: "Can't read this artifact's write history",
    reading: "Reading write history",
    retry: "Retry",
    counts: (writes, conversations) =>
      `${writes} ${writes === 1 ? "write" : "writes"} · ${conversations} ${conversations === 1 ? "conversation" : "conversations"}`,
    scope: "Only writes recorded by agents' file tools are included.",
    leftOut: (count) => `${count} conversations are archived or in hidden projects and are not listed.`,
    more: (count) => `${count} older writes are not listed.`,
  },
);

export function ArtifactWriteHistory({
  artifact,
  children,
  sourceTitle,
  onOpen,
}: {
  artifact: Pick<Artifact, "path" | "agent" | "session_id">;
  children?: ReactNode;
  sourceTitle?: string | null;
  onOpen: (trigger: HTMLButtonElement, write?: ArtifactWrite) => void;
}) {
  const api = useApi();
  const t = useMessages(messages);
  const locale = useLocale();
  const history = useQuery(artifactHistoryQuery(api, artifact.path));
  const state = useReadState(history);
  const [selected, setSelected] = useState(false);
  const [position, setPosition] = useState<ChangePosition>();
  const returning = useRef(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const data =
    state.kind === "ready" && state.data.writes.some((write) => write.action !== "created")
      ? state.data
      : null;
  const open = !!data && selected;
  const info = useId();
  const [showInfo, setShowInfo] = useState(false);
  const select = (value: boolean) => {
    setShowInfo(false);
    if (!value) setPosition(undefined);
    setSelected(value);
  };
  useShortcut(
    { key: "Escape" },
    open || showInfo
      ? (event) => {
          if (event.target instanceof Element && event.target.closest("dialog[open], [role='menu']")) return;
          event.preventDefault();
          if (showInfo) {
            setShowInfo(false);
            return;
          }
          select(false);
          trigger.current?.focus();
        }
      : null,
    "document",
  );
  const conversations = new Set(data?.writes.map((write) => JSON.stringify([write.agent, write.session_id])))
    .size;
  const singleSource =
    conversations === 1 &&
    !!sourceTitle &&
    data?.writes[0]?.agent === artifact.agent &&
    data.writes[0].session_id === artifact.session_id;
  return (
    <>
      {(state.kind === "reading" || state.kind === "first-sync") && (
        <SkeletonRows count={1} label={t.reading} />
      )}
      {state.kind === "after-sync" && <AfterSync />}
      {state.kind === "failed" && (
        <div className="artifact-history-problem">
          <ProblemText role="alert" detail={errorDetail(state.error)}>
            {failureSentence(t.cannotRead, state.error, locale)}
          </ProblemText>
          <Button small variant="ghost" pending={history.isFetching} onClick={() => void history.refetch()}>
            {t.retry}
          </Button>
        </div>
      )}
      {data && (
        <div className="artifact-views" data-history-views="" role="group" aria-label={t.preview}>
          <button type="button" aria-pressed={!open} onClick={() => select(false)}>
            {t.preview}
          </button>
          <button
            type="button"
            ref={trigger}
            aria-pressed={open}
            aria-label={t.history}
            aria-describedby={info}
            onFocus={() => {
              // Library navigation restores this persistent button after reactivating the pane.
              if (returning.current) {
                returning.current = false;
                setSelected(true);
              }
            }}
            onClick={() => select(true)}
          >
            {t.history}
            <span>{data.writes.length}</span>
          </button>
          <button
            className="artifact-history-info"
            type="button"
            aria-label={t.info}
            title={t.info}
            aria-expanded={showInfo}
            aria-controls={info}
            onBlur={() => setShowInfo(false)}
            onClick={(event) => {
              event.currentTarget.focus();
              setShowInfo(!showInfo);
            }}
          >
            <Icon size={16}>
              <circle cx="12" cy="12" r="10" />
              <path d="M12 11v6m0-10v1" />
            </Icon>
          </button>
          <div id={info} className="artifact-history-scope" hidden={!showInfo}>
            <div>{t.counts(data.writes.length, conversations)}</div>
            {t.scope}
          </div>
        </div>
      )}
      <Activity mode={open ? "hidden" : "visible"}>{children}</Activity>
      {open && data && (
        <section className="artifact-history" aria-label={t.history}>
          <ArtifactChanges
            path={artifact.path}
            writes={data.writes}
            singleSource={singleSource}
            position={position}
            onOpen={(write, next) => {
              if (!trigger.current) return;
              setPosition(next);
              returning.current = true;
              setSelected(false);
              onOpen(trigger.current, write);
            }}
          >
            {data.left_out > 0 && <p className="artifact-history-note">{t.leftOut(data.left_out)}</p>}
            {data.more > 0 && <p className="artifact-history-note">{t.more(data.more)}</p>}
          </ArtifactChanges>
        </section>
      )}
    </>
  );
}
