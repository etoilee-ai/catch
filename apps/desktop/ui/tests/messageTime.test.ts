import { describe, expect, it } from "vitest";
import {
  formatMessageTime,
  formatMessageTimeTooltip,
  formatMessageDay,
  formatConversationRange,
} from "../src/lib/messageTime";
import { formatActivity } from "../src/lib/messageTime";

const at = (year: number, month: number, day: number, hour = 4, minute = 18, second = 0) =>
  new Date(year, month - 1, day, hour, minute, second).getTime();
const now = new Date(2026, 11, 9, 12);

describe("message dates", () => {
  it.each([
    [at(2026, 12, 9), "12 月 9 日 04:18", "Dec 9, 4:18 AM"],
    [at(2026, 12, 8), "12 月 8 日 04:18", "Dec 8, 4:18 AM"],
    [at(2025, 12, 18), "2025 年 12 月 18 日 04:18", "Dec 18, 2025, 4:18 AM"],
    [at(2026, 12, 10, 16), "12 月 10 日 16:18", "Dec 10, 4:18 PM"],
  ])("keeps a standalone date on %s", (value, zh, en) => {
    expect(formatMessageTime(value, "zh", now)).toBe(zh);
    expect(formatMessageTime(value, "en", now)).toBe(en);
  });

  it.each([null, undefined, NaN])("names unknown times: %s", (value) => {
    expect(formatMessageTime(value, "zh", now)).toBe("时间未知");
    expect(formatMessageTime(value, "en", now)).toBe("Time unknown");
  });

  it.each([
    [at(2026, 12, 9), "今天 · 12 月 9 日 · 周三", "Today · Wed, Dec 9"],
    [at(2026, 12, 8), "昨天 · 12 月 8 日 · 周二", "Yesterday · Tue, Dec 8"],
    [at(2026, 12, 7), "12 月 7 日 · 周一", "Mon, Dec 7"],
    [at(2025, 12, 18), "2025 年 12 月 18 日 · 周四", "Thu, Dec 18, 2025"],
  ])("labels the local calendar day %s", (value, zh, en) => {
    expect(formatMessageDay(value, "zh", now)).toBe(zh);
    expect(formatMessageDay(value, "en", now)).toBe(en);
  });

  it("shows seconds, year, and the offset at the recorded instant", () => {
    const value = at(2026, 12, 9, 4, 18, 21);
    const offset = new Date(value).getTimezoneOffset();
    const sign = offset <= 0 ? "+" : "-";
    const zone = `UTC${sign}${String(Math.floor(Math.abs(offset) / 60)).padStart(2, "0")}:${String(Math.abs(offset) % 60).padStart(2, "0")}`;
    expect(formatMessageTimeTooltip(value, "zh")).toBe(`2026 年 12 月 9 日 04:18:21 ${zone}`);
    expect(formatMessageTimeTooltip(value, "en")).toBe(`Dec 9, 2026, 4:18:21 AM ${zone}`);
  });

  it.each([
    [at(2026, 12, 9, 0, 3), at(2026, 12, 9, 4, 19), "12 月 9 日 00:03–04:19", "Dec 9, 12:03 AM–4:19 AM"],
    [
      at(2026, 12, 8, 23, 58),
      at(2026, 12, 9, 0, 3),
      "12 月 8 日 23:58 – 12 月 9 日 00:03",
      "Dec 8, 11:58 PM – Dec 9, 12:03 AM",
    ],
    [
      at(2025, 12, 31, 23, 58),
      at(2026, 1, 1, 0, 3),
      "2025 年 12 月 31 日 23:58 – 2026 年 1 月 1 日 00:03",
      "Dec 31, 2025, 11:58 PM – Jan 1, 2026, 12:03 AM",
    ],
  ])("keeps both ends of a conversation unambiguous", (from, to, zh, en) => {
    expect(formatConversationRange(from, to, "zh", now)).toBe(zh);
    expect(formatConversationRange(from, to, "en", now)).toBe(en);
  });
});

describe("last activity", () => {
  it.each([
    [59_999, "刚刚", "Just now"],
    [60_000, "1分钟前", "1 minute ago"],
    [59 * 60_000 + 59_999, "59分钟前", "59 minutes ago"],
    [60 * 60_000, "1小时前", "1 hour ago"],
    [2 * 60 * 60_000 + 59_999, "2小时前", "2 hours ago"],
  ])("switches at the boundary %s", (ago, zh, en) => {
    expect(formatActivity(now.getTime() - ago, "zh", now)).toBe(zh);
    expect(formatActivity(now.getTime() - ago, "en", now)).toBe(en);
  });

  it("checks the calendar day before elapsed minutes, including at New Year", () => {
    expect(formatActivity(at(2026, 12, 8, 23, 58), "zh", new Date(2026, 11, 9, 0, 3))).toBe("昨天");
    expect(formatActivity(at(2025, 12, 31, 23, 58), "en", new Date(2026, 0, 1, 0, 3))).toBe("Yesterday");
    expect(formatActivity(at(2026, 12, 7), "en", now)).toBe("Dec 7");
    expect(formatActivity(at(2025, 12, 18), "zh", now)).toBe("2025 年 12 月 18 日");
  });
});

it.skipIf(process.env.TZ !== "America/New_York")(
  "distinguishes repeated wall times at the daylight-saving fallback",
  () => {
    expect(formatMessageTimeTooltip(Date.UTC(2026, 10, 1, 5, 30), "en")).toBe(
      "Nov 1, 2026, 1:30:00 AM UTC-04:00",
    );
    expect(formatMessageTimeTooltip(Date.UTC(2026, 10, 1, 6, 30), "en")).toBe(
      "Nov 1, 2026, 1:30:00 AM UTC-05:00",
    );
  },
);
