import { afterEach, describe, expect, it, vi } from "vitest";

type FirstSentence = (text: string) => string;

/** Loads `format.ts` afresh, as a WebView with or without `Intl.Segmenter` would run it. */
async function load(segmenter: boolean): Promise<FirstSentence> {
  vi.resetModules();
  if (!segmenter) vi.stubGlobal("Intl", Object.create(Intl, { Segmenter: { value: undefined } }));
  return (await import("../src/lib/format")).firstSentence;
}

afterEach(() => vi.unstubAllGlobals());

describe.each([
  ["with Intl.Segmenter", true],
  ["without Intl.Segmenter", false],
])("first sentence %s", (_, segmenter) => {
  it.each([
    ["登录页在 Safari 上白屏，帮我查一下原因。再记录排查过程。", "登录页在 Safari 上白屏，帮我查一下原因。"],
    ["Fix the login bug\nAdditional context", "Fix the login bug"],
    ["第一行\r\n第二行", "第一行"],
    ["1. Fix the login bug. Then deploy.", "1. Fix the login bug."],
    ["1. 修复登录页。再部署。", "1. 修复登录页。"],
    ["Ask Dr. Smith about it. Then go.", "Ask Dr. Smith about it."],
    ["Use e.g. this one. Next.", "Use e.g. this one."],
  ])("of %j is %j", async (text, sentence) => {
    expect((await load(segmenter))(text)).toBe(sentence);
  });
});
