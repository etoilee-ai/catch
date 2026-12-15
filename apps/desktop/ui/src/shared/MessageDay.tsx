import { useCalendarDay } from "../lib/calendarDay";
import { useLocale } from "../lib/i18n";
import { formatMessageDay } from "../lib/messageTime";
import "./MessageDay.css";

export function MessageDay({ at }: { at: number }) {
  const locale = useLocale();
  const now = useCalendarDay();
  return (
    <div className="message-day">
      <time dateTime={new Date(at).toISOString()}>{formatMessageDay(at, locale, now)}</time>
    </div>
  );
}
