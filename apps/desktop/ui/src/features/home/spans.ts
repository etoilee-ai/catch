import type { Locale } from "../../lib/i18n";

/** The home chart's ranges: the last 14 days, 12 weeks or 12 months. */
export type Range = "day" | "week" | "month";

export const RANGES: readonly Range[] = ["day", "week", "month"];

const RANGE_KEY = "catch.home-range";

/** The range the user last chose on this machine; days when nothing valid is stored (PRD FR-13). */
export function readRange(): Range {
  try {
    const stored = localStorage.getItem(RANGE_KEY);
    const range = RANGES.find((value) => value === stored);
    if (range !== undefined) return range;
  } catch {
    // The page can still open if storage is unavailable.
  }
  return "day";
}

export function saveRange(range: Range) {
  try {
    localStorage.setItem(RANGE_KEY, range);
  } catch {
    // Switching still works for this visit.
  }
}

/**
 * Where each of the chart's columns starts, oldest first, and where the last one ends: days, weeks
 * from Monday or months of the user's calendar, the last one holding `now`. The shell counts
 * conversations between these times, so the columns follow the user's time zone.
 */
export function spansOf(range: Range, now: Date): { starts: number[]; end: number } {
  const year = now.getFullYear();
  const month = now.getMonth();
  const day = now.getDate();
  if (range === "day") {
    const starts = Array.from({ length: 14 }, (_, index) =>
      new Date(year, month, day - 13 + index).getTime(),
    );
    return { starts, end: new Date(year, month, day + 1).getTime() };
  }
  if (range === "week") {
    const monday = day - ((now.getDay() + 6) % 7);
    const starts = Array.from({ length: 12 }, (_, index) =>
      new Date(year, month, monday - 7 * (11 - index)).getTime(),
    );
    return { starts, end: new Date(year, month, monday + 7).getTime() };
  }
  const starts = Array.from({ length: 12 }, (_, index) => new Date(year, month - 11 + index, 1).getTime());
  return { starts, end: new Date(year, month + 1, 1).getTime() };
}

const WEEKDAYS_ZH = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

function monthDay(date: Date, locale: Locale): string {
  return locale === "zh"
    ? `${date.getMonth() + 1} 月 ${date.getDate()} 日`
    : new Intl.DateTimeFormat("en", { month: "short", day: "numeric" }).format(date);
}

/** The date the home page opens with, as the design writes it: 周二 · 11 月 17 日. */
export function formatToday(now: Date, locale: Locale): string {
  if (locale === "zh") return `${WEEKDAYS_ZH[now.getDay()]} · ${monthDay(now, locale)}`;
  const weekday = new Intl.DateTimeFormat("en", { weekday: "long" }).format(now);
  const date = new Intl.DateTimeFormat("en", { month: "long", day: "numeric" }).format(now);
  return `${weekday} · ${date}`;
}

/** What a column of the chart covers, as its card names it; the last one is the current one. */
export function formatSpan(range: Range, start: number, last: boolean, locale: Locale): string {
  const date = new Date(start);
  if (range === "day") {
    if (locale === "zh") {
      return last
        ? `今天 · ${monthDay(date, locale)}`
        : `${monthDay(date, locale)} · ${WEEKDAYS_ZH[date.getDay()]}`;
    }
    const weekday = new Intl.DateTimeFormat("en", { weekday: "short" }).format(date);
    return last ? `Today · ${monthDay(date, locale)}` : `${monthDay(date, locale)} · ${weekday}`;
  }
  if (range === "week") {
    const sunday = new Date(date.getFullYear(), date.getMonth(), date.getDate() + 6);
    const span = `${monthDay(date, locale)} – ${monthDay(sunday, locale)}`;
    if (!last) return span;
    return locale === "zh" ? `本周 · ${span}` : `This week · ${span}`;
  }
  const month =
    locale === "zh"
      ? `${date.getFullYear()} 年 ${date.getMonth() + 1} 月`
      : new Intl.DateTimeFormat("en", { month: "long", year: "numeric" }).format(date);
  if (!last) return month;
  return locale === "zh" ? `本月 · ${month}` : `This month · ${month}`;
}
