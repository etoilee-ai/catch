import { formatClock } from "../../../lib/format";
import { languageTags, type Locale } from "../../../lib/i18n";

/** The spans of time the timeline can show, as the design offers them. */
export type Range = "today" | "three" | "week";

const MINUTE = 60_000;
/** Where today's timeline starts unless something today began earlier: the design's working day. */
const WORKDAY_START = 8;

export interface Tick {
  at: number;
  label: string;
}

/** The time a timeline spans, its labelled marks, and the alternating bands between them. */
export interface TimeWindow {
  start: number;
  end: number;
  ticks: Tick[];
  bands: { start: number; end: number }[];
}

export function startOfDay(ms: number): number {
  const day = new Date(ms);
  day.setHours(0, 0, 0, 0);
  return day.getTime();
}

/** A local calendar day, including days shortened or lengthened by daylight saving time. */
export function shiftDay(ms: number, days: number): number {
  const day = new Date(startOfDay(ms));
  day.setDate(day.getDate() + days);
  return startOfDay(day.getTime());
}

/** A clock-hour occurrence is also bounded by a change in its UTC offset. */
function sameHour(at: number, reference: Date): boolean {
  const date = new Date(at);
  return (
    date.getHours() === reference.getHours() && date.getTimezoneOffset() === reference.getTimezoneOffset()
  );
}

function floorHour(ms: number): number {
  const reference = new Date(ms);
  let at = Math.floor(ms / MINUTE) * MINUTE;
  // Walk real minutes so shortened hours never normalize an activity forward into a clock gap.
  while (new Date(at).getMinutes() !== 0 && sameHour(at - MINUTE, reference)) at -= MINUTE;
  return at;
}

/** Find the next whole clock hour along real time, including the second occurrence of an hour. */
function nextHour(ms: number): number {
  let at = (Math.floor(ms / MINUTE) + 1) * MINUTE;
  while (new Date(at).getMinutes() !== 0) at += MINUTE;
  return at;
}

/**
 * The window of `range` at `now`. Today runs by the hour from 8:00, or from the hour of the
 * earliest activity shown when that was earlier, to the next whole hour after now; the other two
 * run by the day and end with today. `earliest` is the earliest activity the timeline draws today.
 * An explicit anchor freezes browsing on its calendar day; an anchored day shows all its hours.
 */
export function timeWindow(
  range: Range,
  now: number,
  earliest: number | null,
  locale: Locale,
  anchor: number | null = null,
): TimeWindow {
  const today = startOfDay(anchor ?? now);
  let start: number;
  let end: number;
  const ticks: Tick[] = [];
  if (range === "today") {
    const workday = new Date(today).setHours(WORKDAY_START, 0, 0, 0);
    const firstToday = earliest !== null && earliest >= today ? floorHour(earliest) : Infinity;
    start = anchor === null ? Math.min(workday, firstToday, floorHour(now)) : today;
    end = anchor === null ? nextHour(now) : shiftDay(today, 1);
    for (let at = nextHour(start); at < end; at = nextHour(at))
      ticks.push({ at, label: formatClock(at, locale) });
  } else {
    const days = range === "three" ? 3 : 7;
    start = shiftDay(today, 1 - days);
    end = shiftDay(today, 1);
    const weekday = new Intl.DateTimeFormat(languageTags[locale], { weekday: "short" });
    // Three days leave room to name the first day and each noon, which says where in a day a bar
    // falls; seven name each day after the first.
    for (let day = range === "three" ? start : shiftDay(start, 1); day < end; day = shiftDay(day, 1)) {
      ticks.push({ at: day, label: day === startOfDay(now) ? todayLabel(locale) : weekday.format(day) });
      if (range === "three") {
        const noon = new Date(day);
        noon.setHours(12);
        ticks.push({ at: noon.getTime(), label: noonLabel(locale) });
      }
    }
  }
  // Every other stretch between marks is shaded, so time reads without vertical lines.
  const bands = ticks.flatMap((tick, index) =>
    index % 2 === 0 ? [{ start: tick.at, end: ticks[index + 1]?.at ?? end }] : [],
  );
  return { start, end, ticks, bands };
}

/** The inclusive calendar dates actually covered by an axis, including the year across years. */
export function windowDates(window: TimeWindow, locale: Locale): string {
  const date = new Intl.DateTimeFormat(languageTags[locale], {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
  const first = date.format(window.start);
  const last = date.format(window.end - 1);
  return first === last ? first : `${first} – ${last}`;
}

function todayLabel(locale: Locale): string {
  return locale === "zh" ? "今天" : "Today";
}

function noonLabel(locale: Locale): string {
  return locale === "zh" ? "12:00" : "12 PM";
}

/** Where `at` falls across the window, in percent; outside it is below 0 or above 100. */
export function position(window: TimeWindow, at: number): number {
  return ((at - window.start) / (window.end - window.start)) * 100;
}

const activityFormats = new Map<Locale, { zone: string; formatter: Intl.DateTimeFormat }>();

/** Reuse locale setup across rows; replace each locale's formatter when the OS zone changes. */
export function activityTime(at: number, locale: Locale, timeZone: string): string {
  let cached = activityFormats.get(locale);
  if (cached === undefined || cached.zone !== timeZone) {
    cached = {
      zone: timeZone,
      formatter: new Intl.DateTimeFormat(languageTags[locale], {
        year: "numeric",
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
        second: "2-digit",
        timeZoneName: "short",
        timeZone,
      }),
    };
    activityFormats.set(locale, cached);
  }
  return cached.formatter.format(at);
}

/** The largest free interval, so a row label never intercepts a capsule's own tooltip. */
export function activityLabelGap(window: TimeWindow, spans: { start: number; end: number }[]) {
  let cursor = window.start;
  let gap = { start: cursor, end: cursor };
  for (const span of [...spans].sort((a, b) => a.start - b.start)) {
    if (span.start - cursor > gap.end - gap.start) gap = { start: cursor, end: span.start };
    cursor = Math.max(cursor, span.end);
  }
  return window.end - cursor > gap.end - gap.start ? { start: cursor, end: window.end } : gap;
}
