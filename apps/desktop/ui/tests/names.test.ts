import { describe, expect, it } from "vitest";

import { foldCode, formatDuration, formatRecency } from "../src/lib/format";

const lines = (count: number) => `‹${count}›`;
const MINUTE = 60_000;

describe("conversation names", () => {
  it("folds each code block into a marker and keeps the words after it", () => {
    expect(foldCode("看看这个\n```ts\na\nb\n```\n为什么报错\n```\nc\n```", lines)).toBe(
      "看看这个\n‹2› 为什么报错\n‹1› ",
    );
    expect(foldCode("没闭合\n```\na\nb", lines)).toBe("没闭合\n‹2› ");
  });
});

describe("times in lists", () => {
  const now = new Date(2026, 10, 20, 16, 38);
  const at = (days: number, hours: number, minutes = 0) =>
    new Date(2026, 10, 20 - days, hours, minutes).getTime();

  it.each([
    [at(0, 16, 33), "5 分钟前"],
    [at(0, 9, 5), "9:05"],
    [at(1, 23, 50), "昨天"],
    [at(4, 10), "周一"],
    [at(12, 10), "11 月 8 日"],
    [new Date(2025, 10, 8).getTime(), "2025 年 11 月 8 日"],
  ])("say %s as %j", (ms, text) => {
    expect(formatRecency(ms, "zh", now)).toBe(text);
  });

  it.each([
    [40 * 1000, "1 分钟"],
    [12 * MINUTE, "12 分钟"],
    [95 * MINUTE, "1.6 小时"],
    [30 * 60 * MINUTE, "30 小时"],
    [3 * 24 * 60 * MINUTE, "3 天"],
  ])("say a conversation lasting %d ms as %j", (ms, text) => {
    expect(formatDuration(ms, "zh")).toBe(text);
  });
});
