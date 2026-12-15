import { defineMessages, type Locale } from "./i18n";
import { calendarDate, localClock, localDateTime, localDay, utcOffset, wallClockAsUtc } from "./dateTime";

const messages = defineMessages(
  {
    unknown: "时间未知",
    today: "今天",
    yesterday: "昨天",
    day: (date: string, weekday: string) => `${date} · ${weekday}`,
    relativeDay: (relative: string, day: string) => `${relative} · ${day}`,
    justNow: "刚刚",
    minutes: (n: number) => `${n}分钟前`,
    hours: (n: number) => `${n}小时前`,
  },
  {
    unknown: "Time unknown",
    today: "Today",
    yesterday: "Yesterday",
    day: (date: string, weekday: string) => `${weekday}, ${date}`,
    relativeDay: (relative: string, day: string) => `${relative} · ${day}`,
    justNow: "Just now",
    minutes: (n: number) => `${n} ${n === 1 ? "minute" : "minutes"} ago`,
    hours: (n: number) => `${n} ${n === 1 ? "hour" : "hours"} ago`,
  },
);
const weekdays = {
  zh: new Intl.DateTimeFormat("zh-CN", { weekday: "short", timeZone: "UTC" }),
  en: new Intl.DateTimeFormat("en-US", { weekday: "short", timeZone: "UTC" }),
};

export function formatMessageTime(ms: number | null | undefined, locale: Locale, now: Date): string {
  return ms == null || !Number.isFinite(ms) ? messages[locale].unknown : localDateTime(ms, locale, now);
}

export function formatMessageTimeTooltip(ms: number, locale: Locale): string {
  return `${localDateTime(ms, locale, new Date(ms), true, true)} ${utcOffset(ms)}`;
}

export function formatMessageDay(ms: number, locale: Locale, now: Date): string {
  const t = messages[locale];
  const day = t.day(calendarDate(ms, locale, now), weekdays[locale].format(wallClockAsUtc(new Date(ms))));
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  if (localDay(ms) === now.toDateString()) return t.relativeDay(t.today, day);
  if (localDay(ms) === yesterday.toDateString()) return t.relativeDay(t.yesterday, day);
  return day;
}

export function formatConversationRange(from: number, to: number, locale: Locale, now: Date): string {
  const forceYear = new Date(from).getFullYear() !== new Date(to).getFullYear();
  const start = localDateTime(from, locale, now, forceYear);
  return localDay(from) === localDay(to)
    ? `${start}–${localClock(to, locale)}`
    : `${start} – ${localDateTime(to, locale, now, forceYear)}`;
}

export function formatActivity(ms: number | null, locale: Locale, now: Date): string {
  if (ms === null) return "";
  const t = messages[locale];
  if (localDay(ms) === now.toDateString()) {
    const elapsed = now.getTime() - ms;
    if (elapsed < 0) return calendarDate(ms, locale, now);
    if (elapsed < 60_000) return t.justNow;
    if (elapsed < 3_600_000) return t.minutes(Math.floor(elapsed / 60_000));
    return t.hours(Math.floor(elapsed / 3_600_000));
  }
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  return localDay(ms) === yesterday.toDateString() ? t.yesterday : calendarDate(ms, locale, now);
}
