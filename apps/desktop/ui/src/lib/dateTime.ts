import { defineMessages, type Locale } from "./i18n";

const messages = defineMessages(
  {
    date: (year: number | undefined, month: number, day: number, _english: string) =>
      `${year === undefined ? "" : `${year} 年 `}${month} 月 ${day} 日`,
    dateTime: (date: string, time: string) => `${date} ${time}`,
  },
  {
    date: (_year: number | undefined, _month: number, _day: number, english: string) => english,
    dateTime: (date: string, time: string) => `${date}, ${time}`,
  },
);
const english = {
  day: new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" }),
  year: new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  }),
  time: new Intl.DateTimeFormat("en-US", {
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
    timeZone: "UTC",
  }),
  seconds: new Intl.DateTimeFormat("en-US", {
    hour: "numeric",
    minute: "2-digit",
    second: "2-digit",
    hour12: true,
    timeZone: "UTC",
  }),
};
const pad = (value: number) => String(value).padStart(2, "0");

// Cached formatters use UTC only as a carrier for freshly read local wall time. Device timezone
// changes therefore affect an open view without recreating the app's cached formatters.
export function wallClockAsUtc(date: Date): Date {
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000);
}

const dayFormats = new Map<string, Intl.DateTimeFormat>();
export function localDay(ms: number, timeZone?: string): string {
  if (timeZone === undefined) return new Date(ms).toDateString();
  let formatter = dayFormats.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-US", {
      year: "numeric",
      month: "numeric",
      day: "numeric",
      timeZone,
    });
    dayFormats.set(timeZone, formatter);
  }
  return formatter.format(ms);
}

export function calendarDate(ms: number, locale: Locale, now: Date, forceYear = false): string {
  const date = new Date(ms);
  const year = forceYear || date.getFullYear() !== now.getFullYear();
  return messages[locale].date(
    year ? date.getFullYear() : undefined,
    date.getMonth() + 1,
    date.getDate(),
    english[year ? "year" : "day"].format(wallClockAsUtc(date)),
  );
}

export function localClock(ms: number, locale: Locale, seconds = false): string {
  const date = new Date(ms);
  if (locale === "en") return english[seconds ? "seconds" : "time"].format(wallClockAsUtc(date));
  const clock = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  return seconds ? `${clock}:${pad(date.getSeconds())}` : clock;
}

export function localDateTime(
  ms: number,
  locale: Locale,
  now: Date,
  forceYear = false,
  seconds = false,
): string {
  return messages[locale].dateTime(calendarDate(ms, locale, now, forceYear), localClock(ms, locale, seconds));
}

export function utcOffset(ms: number): string {
  const offset = new Date(ms).getTimezoneOffset();
  return `UTC${offset <= 0 ? "+" : "-"}${pad(Math.floor(Math.abs(offset) / 60))}:${pad(Math.abs(offset) % 60)}`;
}
