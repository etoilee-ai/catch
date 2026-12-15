import { useId, useState, type HTMLAttributes, type ReactNode } from "react";

import { defineMessages, useMessages } from "../lib/i18n";
import { Button } from "./Button";
import { usePendingAction } from "./pending";
import { usePulseDelay } from "./skeletonPulse";
import { useSkeletonDelay } from "./skeletonDelay";
import { Icon } from "./Icon";
import "./states.css";

const messages = defineMessages(
  { retry: "重试", details: "详情", copy: "复制", copied: "已复制", copyFailed: "没能复制，再试一次" },
  {
    retry: "Retry",
    details: "Details",
    copy: "Copy",
    copied: "Copied",
    copyFailed: "Couldn’t copy. Try again",
  },
);

type SentenceTag = "p" | "span" | "div";

/**
 * A sentence the user reads, with the failing system's own words (an OS or SQLite error) one click
 * away: a quiet 「详情」 at the end of the sentence opens them below in a compact monospace block,
 * which `onCopy` lets the user copy. Without such words it is the sentence alone.
 */
export function WithDetails({
  as: Tag = "p",
  detail,
  detailsLabel,
  onCopy,
  action,
  children,
  ...attributes
}: {
  as?: SentenceTag;
  detail: string | null | undefined;
  detailsLabel?: string;
  onCopy?: (text: string) => Promise<void>;
  /** What the sentence offers next, such as 重试, placed after 「详情」 so that stays by the words. */
  action?: ReactNode;
  children: ReactNode;
} & Pick<HTMLAttributes<HTMLElement>, "className" | "role" | "id">) {
  const t = useMessages(messages);
  const [open, setOpen] = useState(false);
  const block = useId();
  return (
    <>
      <Tag {...attributes}>
        {children}
        {detail && (
          <button
            type="button"
            className="details-toggle"
            aria-expanded={open}
            aria-controls={block}
            onClick={() => setOpen(!open)}
          >
            {detailsLabel ?? t.details}
            <Icon size={10} stroke={2}>
              <path d={open ? "m6 9 6 6 6-6" : "m9 6 6 6-6 6"} />
            </Icon>
          </button>
        )}
        {action}
      </Tag>
      {detail && open && <DetailsBlock id={block} detail={detail} onCopy={onCopy} />}
    </>
  );
}

/**
 * The failing system's own words in a compact monospace block, which `onCopy` lets the user copy:
 * what 「详情」 opens, or what a control that stands in for it opens.
 */
export function DetailsBlock({
  id,
  detail,
  onCopy,
}: {
  id?: string;
  detail: string;
  onCopy?: (text: string) => Promise<void>;
}) {
  const t = useMessages(messages);
  // Which text the last copy was of, and whether it landed: a new detail starts out uncopied.
  const [copy, setCopy] = useState<{ text: string; done: boolean } | null>(null);
  const copyState = copy !== null && copy.text === detail ? (copy.done ? t.copied : t.copyFailed) : t.copy;
  const copyText = (text: string) =>
    void onCopy?.(text).then(
      () => setCopy({ text, done: true }),
      () => setCopy({ text, done: false }),
    );
  return (
    <div id={id} className="details-block">
      <pre className="details-text">{detail}</pre>
      {onCopy && (
        <button type="button" className="details-copy" onClick={() => copyText(detail)}>
          {copyState}
        </button>
      )}
    </div>
  );
}

/** Shown only after a successful read returned nothing. */
export function EmptyState({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="state">
      <p className="state-title">{title}</p>
      {children !== undefined && <p className="state-body">{children}</p>}
    </div>
  );
}

export function ErrorState({
  title,
  detail,
  technical,
  onCopy,
  onRetry,
}: {
  title: string;
  detail: string;
  /** The failing system's own words, behind 「详情」. */
  technical?: string | null;
  onCopy?: (text: string) => Promise<void>;
  /** A retry that returns its read's promise keeps the button busy until the read answers. */
  onRetry: () => unknown;
}) {
  const t = useMessages(messages);
  // The read reports its own failure; the button only waits for it.
  const retry = usePendingAction(async () => {
    await Promise.resolve(onRetry()).catch(() => {});
  });
  return (
    <div className="state" role="alert">
      <p className="state-title">{title}</p>
      <WithDetails className="state-body" detail={technical} onCopy={onCopy}>
        {detail}
      </WithDetails>
      <Button pending={retry.pending} onClick={retry.start}>
        {t.retry}
      </Button>
    </div>
  );
}

/** Placeholder rows shaped like the list that is loading. */
export function SkeletonRows({
  count,
  label,
  delayed = false,
}: {
  count: number;
  label: string;
  delayed?: boolean;
}) {
  const pulse = usePulseDelay<HTMLUListElement>();
  const shown = useSkeletonDelay(delayed);
  return (
    <ul
      ref={pulse}
      className="skeleton"
      aria-busy="true"
      aria-label={label}
      style={{ visibility: shown ? undefined : "hidden" }}
    >
      {Array.from({ length: count }, (_, index) => (
        <li key={index} className="skeleton-row" />
      ))}
    </ul>
  );
}

/**
 * A placeholder shaped like the text or field that is loading, so the layout holds its place; the
 * label says what is read for assistive technology only. Without one it is decoration beside
 * something else that says so.
 */
export function SkeletonBlock({
  label,
  shape,
  className,
}: {
  label?: string;
  shape: "line";
  /** A tinted surface can give the block a stronger fill, as the project band does. */
  className?: string;
}) {
  const pulse = usePulseDelay<HTMLSpanElement>();
  return (
    <span
      ref={pulse}
      className={className ? `skeleton-block ${className}` : "skeleton-block"}
      data-shape={shape}
      {...(label === undefined ? { "aria-hidden": true } : { role: "status", "aria-label": label })}
    >
      {label !== undefined && <span className="visually-hidden">{label}</span>}
    </span>
  );
}
