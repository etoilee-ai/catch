// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest";

import {
  activityLabelGap,
  activityTime,
  shiftDay,
  timeWindow,
  windowDates,
} from "../src/features/projects/board/timeline";

afterEach(() => vi.unstubAllEnvs());

it.each([new Date(2026, 2, 8), new Date(2026, 10, 1), new Date(2026, 0, 1)])(
  "keeps historical spans on local calendar days around %s",
  (date) => {
    const anchor = new Date(date.getFullYear(), date.getMonth(), date.getDate(), 23, 59).getTime();
    const now = new Date(2026, 11, 9, 12).getTime();
    for (const [range, days] of [
      ["today", 1],
      ["three", 3],
      ["week", 7],
    ] as const) {
      const window = timeWindow(range, now, null, "en", anchor);
      expect(window.start).toBe(
        new Date(date.getFullYear(), date.getMonth(), date.getDate() - days + 1).getTime(),
      );
      expect(window.end).toBe(new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1).getTime());
      expect(window.start).toBeLessThanOrEqual(anchor);
      expect(window.end).toBeGreaterThan(anchor);
      expect(window.ticks.some((tick) => tick.label === "Today")).toBe(false);
      expect(window.ticks.every((tick) => tick.at >= window.start && tick.at < window.end)).toBe(true);
    }
    expect(shiftDay(anchor, -6)).toBe(
      new Date(date.getFullYear(), date.getMonth(), date.getDate() - 6).getTime(),
    );
  },
);

it("names both years when the historical window crosses new year", () => {
  const window = timeWindow(
    "week",
    new Date(2026, 11, 9).getTime(),
    null,
    "en",
    new Date(2026, 0, 1, 22).getTime(),
  );
  expect(windowDates(window, "en")).toContain("2025");
  expect(windowDates(window, "en")).toContain("2026");
});

it("keeps activity context correct when the requested time zone changes", () => {
  const at = new Date("2026-12-09T12:00:00Z").getTime();
  expect(activityTime(at, "en", "UTC")).toContain("12:00:00");
  expect(activityTime(at, "en", "America/Havana")).toContain("7:00:00");
  expect(activityTime(at, "en", "UTC")).toContain("12:00:00");
});

it.each([
  { zone: "America/Los_Angeles", now: "2026-11-01T09:15:00Z", hour: 1, end: "2026-11-01T10:00:00Z" },
  { zone: "America/Havana", now: "2026-11-01T05:15:00Z", hour: 0, end: "2026-11-01T06:00:00Z" },
  { zone: "Australia/Lord_Howe", now: "2026-10-03T15:35:00Z", hour: 2, end: "2026-10-03T16:00:00Z" },
  { zone: "Australia/Lord_Howe", now: "2026-04-04T15:15:00Z", hour: 1, end: "2026-04-04T15:30:00Z" },
])("keeps Today on valid local hours around $now in $zone", ({ zone, now, hour, end }) => {
  vi.stubEnv("TZ", zone);
  const at = new Date(now).getTime();
  expect(new Date(at).getHours()).toBe(hour);
  const window = timeWindow("today", at, null, "en");
  expect(window.start).toBeLessThanOrEqual(at);
  expect(window.end).toBe(new Date(end).getTime());
  expect(new Date(window.start).getHours()).toBe(hour);
});

it.each([
  {
    spans: [
      { start: 1000, end: 1760 },
      { start: 1780, end: 1950 },
    ],
  },
  { spans: [{ start: 1400, end: 1800 }] },
])("keeps hover text in an unoccupied interval for $spans", ({ spans }) => {
  const window = { start: 1000, end: 2000, ticks: [], bands: [] };
  const gap = activityLabelGap(window, spans);
  expect(gap.end).toBeGreaterThan(gap.start);
  expect(gap.start).toBeGreaterThanOrEqual(window.start);
  expect(gap.end).toBeLessThanOrEqual(window.end);
  expect(spans.every((span) => gap.end <= span.start || gap.start >= span.end)).toBe(true);
});

it.each(["2026-09-26T14:05:00Z", "2026-09-26T14:25:00Z"])(
  "keeps activity in Chatham's shortened hour visible at %s",
  (now) => {
    vi.stubEnv("TZ", "Pacific/Chatham");
    const at = new Date(now).getTime();
    const earliest = new Date("2026-09-26T14:02:00Z").getTime();
    expect(new Date(earliest).getHours()).toBe(3);
    const window = timeWindow("today", at, earliest, "en");
    expect(window.start).toBe(new Date("2026-09-26T14:00:00Z").getTime());
    expect(window.start).toBeLessThanOrEqual(earliest);
    expect(window.end).toBeGreaterThan(at);
  },
);

it("ends beyond the current instant when the next whole hour has two occurrences", () => {
  vi.stubEnv("TZ", "Pacific/Chatham");
  const now = new Date("2026-04-04T14:05:00Z").getTime();
  expect(new Date(now).getHours()).toBe(2);
  const window = timeWindow("today", now, null, "en");
  expect(window.end).toBe(new Date("2026-04-04T14:15:00Z").getTime());
  expect(window.end).toBeGreaterThan(now);
});

it("returns ticks to whole clock hours after a shortened first hour", () => {
  vi.stubEnv("TZ", "Pacific/Chatham");
  const now = new Date("2026-09-26T16:15:00Z").getTime();
  const earliest = new Date("2026-09-26T14:02:00Z").getTime();
  const window = timeWindow("today", now, earliest, "en");
  expect(window.ticks.length).toBeGreaterThan(0);
  expect(window.ticks.every((tick) => new Date(tick.at).getMinutes() === 0)).toBe(true);
});

it.each([
  { zone: "America/Los_Angeles", date: "2026-03-08" },
  { zone: "America/Los_Angeles", date: "2026-11-01" },
  { zone: "America/Havana", date: "2026-03-08" },
  { zone: "America/Havana", date: "2026-11-01" },
  { zone: "Australia/Lord_Howe", date: "2026-10-04" },
  { zone: "Australia/Lord_Howe", date: "2026-04-05" },
  { zone: "Pacific/Chatham", date: "2026-09-27" },
  { zone: "Pacific/Chatham", date: "2026-04-05" },
])("starts at 08:00 local time on $date in $zone", ({ zone, date }) => {
  vi.stubEnv("TZ", zone);
  const now = new Date(`${date}T10:00:00`).getTime();
  expect(new Date(now).getHours()).toBe(10);
  const window = timeWindow("today", now, null, "en");
  expect(new Date(window.start).getHours()).toBe(8);
  expect(new Date(window.start).getMinutes()).toBe(0);
});
