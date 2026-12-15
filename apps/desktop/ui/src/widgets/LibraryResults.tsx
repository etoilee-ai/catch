import { Fragment, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { localClock } from "../lib/dateTime";
import { defineMessages, useMessages, useLocale } from "../lib/i18n";
import { SegmentedControl } from "../shared/SegmentedControl";
import { Button } from "../shared/Button";
import type { LibraryHit } from "./library-matches";
import "./LibraryResults.css";

const messages = defineMessages(
  {
    label: "正文匹配项",
    files: "会话文件",
    matches: "匹配项",
    view: "侧栏内容",
    round: (n: number) => "第 " + n + " 轮",
    user: "你",
    agent: "Agent",
    other: "正文",
    prev: "上一页",
    next: "下一页",
  },
  {
    label: "Matches in document",
    files: "Files",
    matches: "Matches",
    view: "Sidebar view",
    round: (n: number) => "Turn " + n,
    user: "You",
    agent: "Agent",
    other: "Document",
    prev: "Previous page",
    next: "Next page",
  },
);

type Results = { agentName?: string; hits: LibraryHit[]; index: number; select: (index: number) => void };
export function LibraryResults({ rail, ...props }: Results & { rail: HTMLDivElement | null }) {
  const t = useMessages(messages);
  const [view, setView] = useState<"files" | "results">("results");
  const popup = useRef<HTMLDivElement>(null);
  const id = useId();
  const count = props.hits.length;
  const status = (
    <span role="status">
      {props.index + 1} / {count}
    </span>
  );
  if (!rail)
    return (
      <>
        <button
          type="button"
          className="library-show-results"
          onClick={(event) => event.currentTarget.focus({ preventScroll: true })}
          aria-label={t.label}
          popoverTarget={id}
        >
          {status}
        </button>
        <div
          popover="auto"
          id={id}
          className="library-popup-results"
          ref={popup}
          onToggle={(event) => {
            if (event.newState === "open") {
              const active = event.currentTarget.querySelector<HTMLButtonElement>("button[aria-current]");
              active?.focus({ preventScroll: true });
              showCurrent(active);
            }
          }}
        >
          <MatchList
            {...props}
            select={(i) => {
              popup.current?.hidePopover();
              props.select(i);
            }}
          />
        </div>
      </>
    );
  return (
    <>
      {status}
      {createPortal(
        <>
          <SegmentedControl<"files" | "results">
            label={t.view}
            value={view}
            onChange={setView}
            options={[
              { value: "files", label: t.files },
              { value: "results", label: t.matches + " " + count },
            ]}
          />
          {view === "results" && <MatchList {...props} />}
        </>,
        rail,
      )}
    </>
  );
}

function showCurrent(row: HTMLButtonElement | null) {
  row?.scrollIntoView?.({ block: "nearest" });
}

// Bound the rendered snippets even for a single-character search in a large archive.
const pageSize = 50;
function MatchList({ hits, index, select, agentName }: Results) {
  const t = useMessages(messages);
  const locale = useLocale();
  const start = Math.floor(index / pageSize) * pageSize;
  const page = hits.slice(start, start + pageSize);
  return (
    <nav className="library-results" aria-label={t.label}>
      {start > 0 && (
        <Button small variant="ghost" onClick={() => select(start - 1)}>
          {t.prev}
        </Button>
      )}
      {page.map((hit, i) => {
        const n = start + i;
        const role =
          hit.role === "user" ? t.user : hit.role === "assistant" ? (agentName ?? t.agent) : t.other;
        return (
          <Fragment key={n}>
            {hit.turn > 0 && hit.turn !== page[i - 1]?.turn && <strong>{t.round(hit.turn)}</strong>}
            <button
              className="library-hit"
              ref={index === n ? showCurrent : null}
              aria-current={n === index ? "location" : undefined}
              type="button"
              onClick={() => select(n)}
            >
              <small>
                {role}
                {hit.at != null && " · " + localClock(hit.at, locale, false)}
              </small>
              <Snippet hit={hit} />
            </button>
          </Fragment>
        );
      })}
      {start + pageSize < hits.length && (
        <Button small variant="ghost" onClick={() => select(start + pageSize)}>
          {t.next}
        </Button>
      )}
    </nav>
  );
}

function Snippet({ hit: { text, offset, length } }: { hit: LibraryHit }) {
  const start = Math.max(0, offset - 12),
    end = offset + length;
  const before = text.slice(start, offset).replace(/^[\uDC00-\uDFFF]/u, "");
  const after = text.slice(end, end + 24).replace(/[\uD800-\uDBFF]$/u, "");
  const match = text.slice(offset, Math.min(end, offset + 48)).replace(/[\uD800-\uDBFF]$/u, "");
  return (
    <span>
      {start > 0 ? "…" : ""}
      {before}
      <mark>{match}</mark>
      {length > 48 ? "…" : after}
      {length <= 48 && end + 24 < text.length ? "…" : ""}
    </span>
  );
}
