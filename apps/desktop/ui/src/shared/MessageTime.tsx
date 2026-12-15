import { localClock } from "../lib/dateTime";
import { useCalendarDay } from "../lib/calendarDay";
import { useLocale } from "../lib/i18n";
import { formatMessageTime, formatMessageTimeTooltip } from "../lib/messageTime";
import { Tooltip } from "./Tooltip";

export function MessageTime({
  at,
  className,
  clockOnly,
}: {
  clockOnly?: boolean;
  at: number | null;
  className?: string;
}) {
  const locale = useLocale();
  const now = useCalendarDay();
  if (at === null || !Number.isFinite(at))
    return <span className={className}>{formatMessageTime(at, locale, now)}</span>;
  return (
    <Tooltip content={formatMessageTimeTooltip(at, locale)} dismissOnEscape>
      {(describedBy) => (
        <time
          className={className}
          dateTime={new Date(at).toISOString()}
          tabIndex={0}
          aria-describedby={describedBy}
        >
          {clockOnly ? localClock(at, locale) : formatMessageTime(at, locale, now)}
        </time>
      )}
    </Tooltip>
  );
}
