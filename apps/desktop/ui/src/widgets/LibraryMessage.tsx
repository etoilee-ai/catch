import { useCalendarDay } from "../lib/calendarDay";
import { localClock } from "../lib/dateTime";
import { useLocale, type Locale } from "../lib/i18n";
import { formatMessageTime, formatMessageTimeTooltip } from "../lib/messageTime";
import { MarkdownContent } from "../shared/MarkdownContent";
import { Tooltip } from "../shared/Tooltip";
import type { LibraryMessage } from "./library-document";

function preciseTime(at: number | null, locale: Locale, now: Date) {
  return at === null ? formatMessageTime(at, locale, now) : formatMessageTimeTooltip(at, locale);
}

export function LibraryGroupTime({ messages, seconds }: { messages: LibraryMessage[]; seconds: boolean }) {
  const locale = useLocale();
  const now = useCalendarDay();
  const from = messages[0]!.at;
  const to = messages.at(-1)!.at;
  const clock = (at: number | null) =>
    at === null ? formatMessageTime(null, locale, now) : localClock(at, locale, seconds);
  const range = from !== to;
  const start = clock(from),
    end = clock(to);
  const label = range && start !== end ? start + "–" + end : start;
  const detail = range
    ? `${preciseTime(from, locale, now)} – ${preciseTime(to, locale, now)}`
    : preciseTime(from, locale, now);
  return (
    <Tooltip content={detail} dismissOnEscape>
      {(describedBy) =>
        messages[0]!.role === "user" && from !== null ? (
          <time dateTime={new Date(from).toISOString()} tabIndex={0} aria-describedby={describedBy}>
            {label}
          </time>
        ) : (
          <span tabIndex={0} aria-describedby={describedBy}>
            {label}
          </span>
        )
      }
    </Tooltip>
  );
}

export function LibraryMessageBody({
  message,
  clock = false,
  seconds = false,
}: {
  message: LibraryMessage;
  clock?: boolean;
  seconds?: boolean;
}) {
  const locale = useLocale();
  const now = useCalendarDay();
  const at = message.at;
  return (
    <div className="library-message" data-at={at ?? undefined} data-clock={clock || undefined}>
      {clock &&
        (at === null ? (
          <span className="library-clock">{formatMessageTime(null, locale, now)}</span>
        ) : (
          <time
            className="library-clock"
            dateTime={new Date(at).toISOString()}
            aria-label={preciseTime(at, locale, now)}
          >
            {localClock(at, locale, seconds)}
          </time>
        ))}
      <MarkdownContent text={message.text} className="library-markdown" />
    </div>
  );
}
