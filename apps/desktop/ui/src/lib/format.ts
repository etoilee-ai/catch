import { languageTags, type Locale } from "./i18n";

function timeFormats(locale: Locale) {
  const tag = languageTags[locale];
  return {
    // 9:40, not 09:40, as the design writes the clock.
    time: new Intl.DateTimeFormat(tag, { hour: "numeric", minute: "2-digit" }),
    dayAndTime: new Intl.DateTimeFormat(tag, {
      month: "numeric",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    }),
  };
}

const formats = { zh: timeFormats("zh"), en: timeFormats("en") };

/** The clock, written the same way across the app. */
export function formatClock(ms: number, locale: Locale): string {
  return formats[locale].time.format(new Date(ms));
}

/** Today's times show the clock only; earlier ones add the date. */
export function formatTime(ms: number | null | undefined, locale: Locale, now: Date = new Date()): string {
  if (ms === null || ms === undefined) return "";
  const date = new Date(ms);
  const { time, dayAndTime } = formats[locale];
  return date.toDateString() === now.toDateString() ? time.format(date) : dayAndTime.format(date);
}

const sentences =
  typeof Intl.Segmenter === "function" ? new Intl.Segmenter("zh", { granularity: "sentence" }) : null;
// Older WebViews end a sentence at the common Chinese and English terminal marks and, as in
// Unicode's sentence rule SB4, at paragraph separators.
const sentenceEnd = /[。！？!?]+[”’"'」』）)]*|\.[”’"'」』）)]*(?=\s|$)|[\n\r\u0085\u2028\u2029]/gu;
// Both ways also break after a list number ("1.") or a title before a name ("Dr."), where the
// user's sentence has only begun.
const notASentenceEnd = /(?:^\d+|\b(?:Mr|Mrs|Ms|Dr|Prof|St|vs|e\.g|i\.e))\.$/iu;

function* segments(text: string): Generator<string> {
  if (sentences !== null) {
    for (const { segment } of sentences.segment(text)) yield segment;
    return;
  }
  let start = 0;
  for (const end of text.matchAll(sentenceEnd)) {
    const stop = end.index + end[0].length;
    yield text.slice(start, stop);
    start = stop;
  }
  if (start < text.length) yield text.slice(start);
}

/** Sentence boundaries can include adjacent whitespace, so trim only the edges. */
export function firstSentence(text: string): string {
  let sentence = "";
  for (const segment of segments(text.trimStart())) {
    sentence += segment;
    if (!notASentenceEnd.test(sentence.trimEnd())) break;
  }
  return sentence.trimEnd();
}

/** Line breaks become spaces so a message reads as one line (PRD FR-11). */
export function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/**
 * Fenced code blocks as one short marker, so a name or hint keeps the words around them (PRD
 * FR-11). The line break after a block goes with it, so the words after it stay in the sentence.
 */
export function foldCode(text: string, marker: (lines: number) => string): string {
  return text.replace(
    /```[^\n]*\n([\s\S]*?)(?:```[^\S\n]*\n?|$)/gu,
    (_, body: string) => `${marker(body.replace(/\n$/u, "").split("\n").length)} `,
  );
}

/**
 * Chinese text keeps a space between a number and the words around it, as the design writes
 * 「18 分钟前」 and 「11 月 3 日」; Intl writes them together.
 */
function spaced(text: string, locale: Locale): string {
  if (locale !== "zh") return text;
  return text.replace(/(\d)(?=[^\d\s.,:/-])/gu, "$1 ").replace(/([^\d\s.,:/-])(?=\d)/gu, "$1 ");
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

function startOfDay(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

/** Under a minute ago: a sync that recent is said to have happened just now, not minutes ago. */
export function isJustNow(ms: number, now: Date = new Date()): boolean {
  return now.getTime() - ms < MINUTE;
}

/**
 * When something last happened, as a list's "recent" column says it: minutes ago within the hour,
 * the clock today, "yesterday", the weekday within the week, otherwise the date.
 */
export function formatRecency(ms: number | null, locale: Locale, now: Date = new Date()): string {
  if (ms === null) return "";
  const tag = languageTags[locale];
  const ago = now.getTime() - ms;
  if (ago >= 0 && ago < HOUR) {
    return spaced(
      new Intl.RelativeTimeFormat(tag, { numeric: "auto" }).format(-Math.floor(ago / MINUTE), "minute"),
      locale,
    );
  }
  const date = new Date(ms);
  const days = Math.round((startOfDay(now) - startOfDay(date)) / DAY);
  if (days === 0) return formats[locale].time.format(date);
  if (days === 1) return new Intl.RelativeTimeFormat(tag, { numeric: "auto" }).format(-1, "day");
  if (days > 1 && days < 7) return new Intl.DateTimeFormat(tag, { weekday: "short" }).format(date);
  return formatDay(ms, locale, now);
}

/** A calendar day; the year only when it is not the current one. */
export function formatDay(ms: number, locale: Locale, now: Date = new Date()): string {
  const date = new Date(ms);
  const year = date.getFullYear() === now.getFullYear() ? undefined : "numeric";
  return spaced(
    new Intl.DateTimeFormat(languageTags[locale], { year, month: "short", day: "numeric" }).format(date),
    locale,
  );
}

/** How long something lasted: minutes under an hour, hours under two days, then days. */
export function formatDuration(ms: number, locale: Locale): string {
  const [value, unit] =
    ms < HOUR
      ? [Math.max(1, Math.round(ms / MINUTE)), "minute"]
      : ms < 2 * DAY
        ? [ms / HOUR, "hour"]
        : [ms / DAY, "day"];
  return spaced(
    new Intl.NumberFormat(languageTags[locale], {
      style: "unit",
      unit,
      unitDisplay: "long",
      maximumFractionDigits: 1,
    }).format(value),
    locale,
  );
}

/**
 * When a project was last active, as the design's home table and first-run list say it: minutes
 * ago within the hour, then today's or yesterday's clock, then the date.
 */
export function formatLastActivity(ms: number | null, locale: Locale, now: Date = new Date()): string {
  if (ms === null) return "";
  const date = new Date(ms);
  const ago = now.getTime() - ms;
  const days = Math.round((startOfDay(now) - startOfDay(date)) / DAY);
  const clock = formats[locale].time.format(date);
  if (locale === "zh") {
    if (ago >= 0 && ago < HOUR) return `${Math.max(1, Math.floor(ago / MINUTE))} 分钟前`;
    if (days === 0) return `今天 ${clock}`;
    if (days === 1) return `昨天 ${clock}`;
    return date.getFullYear() === now.getFullYear()
      ? `${date.getMonth() + 1} 月 ${date.getDate()} 日`
      : `${date.getFullYear()} 年 ${date.getMonth() + 1} 月 ${date.getDate()} 日`;
  }
  if (ago >= 0 && ago < HOUR) {
    const minutes = Math.max(1, Math.floor(ago / MINUTE));
    return `${minutes} ${minutes === 1 ? "minute" : "minutes"} ago`;
  }
  if (days === 0) return `Today ${clock}`;
  if (days === 1) return `Yesterday ${clock}`;
  return formatDay(ms, locale, now);
}
