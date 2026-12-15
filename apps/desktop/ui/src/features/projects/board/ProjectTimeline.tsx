import { useLayoutEffect, useRef, type CSSProperties } from "react";

import { formatClock } from "../../../lib/format";
import { useLocale, useMessages } from "../../../lib/i18n";
import { Spinner } from "../../../shared/Spinner";
import { messages } from "../messages";
import { activityLabelGap, activityTime, position, startOfDay, type TimeWindow } from "./timeline";
import type { Conversation } from "./tree";
import "./ProjectTreeTimeline.css";

export function TimelineHeading({
  window,
  now,
  reading,
}: {
  window: TimeWindow;
  now: number;
  reading: boolean;
}) {
  const locale = useLocale();
  const ruler = useRef<HTMLSpanElement>(null);
  const clockBadge = useRef<HTMLSpanElement>(null);
  const showsNow = now >= window.start && now < window.end;
  useLayoutEffect(() => {
    const axis = ruler.current;
    const badge = clockBadge.current;
    if (!axis || typeof ResizeObserver === "undefined") return;
    const ticks = Array.from(axis.querySelectorAll<HTMLElement>(".timeline-tick"))
      .reverse()
      .sort((a, b) => Number(b.hasAttribute("data-date")) - Number(a.hasAttribute("data-date")));
    const layout = () => {
      const bounds = axis.getBoundingClientRect();
      const clockBounds = badge?.getBoundingClientRect();
      const clockLeft = clockBounds ? clockBounds.left - bounds.left : Infinity;
      const clockRight = clockBounds ? clockBounds.right - bounds.left : -Infinity;
      const shown: { left: number; right: number }[] = [];
      const labels = ticks.map((tick) => {
        const width = tick.offsetWidth;
        const tickLeft = Math.min(tick.offsetLeft, bounds.width - width);
        // Let dates move just before the clock so both can fit on the same line.
        const left =
          tick.hasAttribute("data-date") && tickLeft < clockRight
            ? Math.min(tickLeft, clockLeft - width)
            : tickLeft;
        const right = left + width;
        const coversClock = left < clockRight && right > clockLeft;
        const overlaps = shown.some((range) => left < range.right && right > range.left);
        const visible = left >= 0 && !overlaps && !coversClock;
        if (visible) shown.push({ left, right });
        return { tick, visible, shift: left - tick.offsetLeft };
      });
      for (const { tick, visible, shift } of labels) {
        tick.toggleAttribute("data-crowded", !visible);
        tick.style.translate = shift === 0 ? "" : `${shift}px`;
      }
    };
    layout();
    const resize = new ResizeObserver(layout);
    resize.observe(axis);
    return () => resize.disconnect();
  });

  return (
    <span className="tree-timeline" ref={ruler}>
      {/* One spinner for the whole timeline while it is read; the rows keep only their lanes. */}
      {reading && (
        <span className="timeline-reading">
          <Spinner />
        </span>
      )}
      {window.ticks.map((tick) => (
        <span
          key={tick.at}
          className="timeline-tick"
          data-date={tick.at === startOfDay(tick.at) || undefined}
          style={{ left: `${position(window, tick.at)}%` }}
        >
          {tick.label}
        </span>
      ))}
      {showsNow && (
        <span
          ref={clockBadge}
          className="timeline-now-label"
          style={{ "--timeline-now-position": `${position(window, now)}%` } as CSSProperties}
        >
          {formatClock(now, locale)}
        </span>
      )}
    </span>
  );
}

/** The alternating bands and the 「现在」 line behind a row, so time reads without vertical lines. */
export function Lanes({ window, now }: { window: TimeWindow; now: number }) {
  return (
    <>
      {window.bands.map((band) => (
        <span
          key={band.start}
          className="timeline-band"
          style={{
            left: `${position(window, band.start)}%`,
            width: `${position(window, band.end) - position(window, band.start)}%`,
          }}
        />
      ))}
      {now >= window.start && now < window.end && (
        <span className="timeline-now" style={{ left: `${position(window, now)}%` }} />
      )}
    </>
  );
}

export function Spans({
  conversation,
  title,
  timeZone,
  window,
  agent,
  located,
  onLocate,
}: {
  conversation: Conversation;
  title: string | null;
  timeZone: string;
  window: TimeWindow;
  agent: string;
  located: number | null;
  onLocate: (conversation: Conversation, at: number) => void;
}) {
  const locale = useLocale();
  const t = useMessages(messages);
  const visible = conversation.spans.flatMap((span) => {
    if ((span.start ?? 0) >= window.end) return [];
    const start = Math.max(span.start ?? 0, window.start);
    const end = Math.min(span.end ?? 0, window.end);
    return end < start ? [] : [{ start, end, span }];
  });
  if (visible.length === 0) {
    const at = conversation.session.updated_at;
    if (at === null || !Number.isFinite(new Date(at).getTime())) {
      return <span className="timeline-earlier">{t.unknownActivityTime}</span>;
    }
    // A loaded range with no activity at this timestamp must not offer a jump to itself.
    if (at >= window.start && at < window.end) return null;
    return (
      <button
        type="button"
        className="timeline-earlier"
        aria-label={t.locateNamedConversation(
          at < window.start ? t.earlier : t.later,
          title ?? t.noWords,
          agent,
          activityTime(at, locale, timeZone),
        )}
        title={t.locateConversation}
        onClick={(event) => {
          // The marker disappears after the jump; keep focus on this conversation's stable title.
          event.currentTarget.closest("li")?.querySelector<HTMLButtonElement>("button.tree-name")?.focus();
          onLocate(conversation, at);
        }}
      >
        {at < window.start ? t.earlier : t.later}
      </button>
    );
  }
  const first = visible[0]!.start;
  const last = visible.at(-1)!.end;
  const interval = (from: number, to: number, partial: boolean) => {
    const start = formatClock(from, locale);
    const end = formatClock(to, locale);
    return partial ? t.activityWithinWindow(start, end) : `${start} – ${end}`;
  };
  const partial =
    (conversation.session.started_at ?? first) < window.start ||
    (conversation.session.updated_at ?? last) >= window.end;
  const label = interval(first, last, partial);
  const gap = activityLabelGap(window, visible);
  const labelAt = position(window, gap.start);
  const labelSpace = position(window, gap.end) - labelAt;
  return (
    <>
      <span
        className="timeline-track"
        title={label}
        style={{
          left: `${position(window, first)}%`,
          width: `${position(window, last) - position(window, first)}%`,
        }}
      />
      {visible.map(({ start, end, span }) => (
        <span
          key={span.start}
          className="timeline-capsule"
          data-located={
            (located !== null && (span.start ?? start) <= located && (span.end ?? end) >= located) ||
            undefined
          }
          title={`${agent} · ${interval(start, end, (span.start ?? start) < window.start || (span.end ?? end) >= window.end)}`}
          style={{
            left: `${position(window, start)}%`,
            width: `${position(window, end) - position(window, start)}%`,
          }}
        />
      ))}
      <span
        className="timeline-span-label"
        title={label}
        style={{
          left: `min(${labelAt + labelSpace}%, calc(${labelAt}% + var(--space-4)))`,
          maxWidth: `max(0%, calc(${labelSpace}% - var(--space-6)))`,
        }}
      >
        {label}
      </span>
    </>
  );
}
