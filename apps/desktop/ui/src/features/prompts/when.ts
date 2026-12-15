import { formatClock, formatDay } from "../../lib/format";
import { languageTags, type Locale } from "../../lib/i18n";

const weekdays = {
  zh: new Intl.DateTimeFormat(languageTags.zh, { weekday: "short" }),
  en: new Intl.DateTimeFormat(languageTags.en, { weekday: "short" }),
};
const words = { zh: { today: "今天", yesterday: "昨天" }, en: { today: "Today", yesterday: "Yesterday" } };

function startOfDay(date: Date, daysBefore = 0): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() - daysBefore).getTime();
}

/** The local calendar day a prompt was sent on, to group by; `""` when its time is unknown. */
export function dayKey(ms: number | null): string {
  if (ms === null) return "";
  return String(startOfDay(new Date(ms)));
}

/**
 * The day as the design labels its groups: 今天, 昨天, the weekday within the last week, the date
 * before that (with the year when it is not this year's).
 */
export function dayLabel(ms: number, locale: Locale, now: Date = new Date()): string {
  if (ms >= startOfDay(now)) return words[locale].today;
  if (ms >= startOfDay(now, 1)) return words[locale].yesterday;
  if (ms >= startOfDay(now, 6)) return weekdays[locale].format(new Date(ms));
  return formatDay(ms, locale, now);
}

/**
 * When a prompt was sent, as its row says it: the clock today, the day and the clock before.
 * `today` names today too, where the row does not sit under a day's label.
 */
export function sentAt(ms: number | null, locale: Locale, today = false, now: Date = new Date()): string {
  if (ms === null) return "";
  const time = formatClock(ms, locale);
  if (ms >= startOfDay(now) && !today) return time;
  return `${dayLabel(ms, locale, now)} ${time}`;
}
