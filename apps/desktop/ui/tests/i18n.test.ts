import { describe, expect, it } from "vitest";

import { defineMessages, localeFromLanguage } from "../src/lib/i18n";

describe("locale", () => {
  it.each([
    ["zh-CN", "zh"],
    ["zh-TW", "zh"],
    ["zh", "zh"],
    ["en-US", "en"],
    ["ja-JP", "en"],
  ])("for system language %s is %s", (language, locale) => {
    expect(localeFromLanguage(language)).toBe(locale);
  });
});

// `pnpm typecheck` runs over this file: each @ts-expect-error fails it once the table it marks
// stops being a type error.
describe("message tables", () => {
  it("require English for every Chinese message, and nothing else", () => {
    const messages = defineMessages({ retry: "重试" }, { retry: "Retry" });
    expect(messages.en.retry).toBe("Retry");

    // @ts-expect-error English lacks `retrying`.
    defineMessages({ retry: "重试", retrying: "正在重试…" }, { retry: "Retry" });
    // @ts-expect-error English has a message Chinese lacks.
    defineMessages({ retry: "重试" }, { retry: "Retry", retrying: "Retrying…" });
    // @ts-expect-error English takes a different value.
    defineMessages({ turns: (n: number) => `${n} 轮` }, { turns: (n: string) => `${n} turns` });
  });
});
