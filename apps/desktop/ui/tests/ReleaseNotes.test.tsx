import { cleanup } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";

import { ReleaseNotes } from "../src/features/settings/ReleaseNotes";
import { renderSummary, validateSummary } from "../../../../scripts/release-promotion/notes-data";
import { renderWithProviders } from "./support/renderWithProviders";
import { createFakeApi } from "./support/fakeApi";
import { testData } from "./fixture";

afterEach(cleanup);

it("renders generated inline punctuation literally and emphasizes only the title", () => {
  const sha = "a".repeat(40);
  const summary = validateSummary(
    {
      items: [
        {
          title: "更新重试",
          titleEn: "Retry updates",
          textEn: "Retry **once**.",
          text: "保留 ~~字面内容~~、`code`、*星号* 与 &copy;。",
          commits: [sha],
        },
      ],
      excluded: [],
    },
    [{ sha, title: "Fix updates", prs: [] }],
  );
  const { container } = renderWithProviders(
    <ReleaseNotes version="0.5.0" text={renderSummary("0.5.0", summary)} />,
    { api: createFakeApi(testData) },
  );
  expect(container.querySelector("a")).toBeNull();
  expect(container.querySelector("del")).toBeNull();
  expect(container.textContent).toContain("保留 ~~字面内容~~、`code`、*星号* 与 &copy;。");
  expect(container.querySelectorAll("strong")).toHaveLength(1);
  expect(container.querySelector("strong")?.textContent).toBe("更新重试");
});

it.each(["## 0.5.0\n", "\n\n## v0.5.0\n", "\r\n\r\n## v0.5.0\r\n", "0.5.0\n---\n"])(
  "omits only the leading version heading: %s",
  (heading) => {
    const { container } = renderWithProviders(
      <ReleaseNotes version="0.5.0" text={`${heading}\n- **更新重试**：可重试。`} />,
      { api: createFakeApi(testData) },
    );
    expect(container.textContent).not.toContain("0.5.0");
    expect(container.textContent?.trim()).toBe("更新重试：可重试。");
    expect(container.querySelector("strong")?.textContent).toBe("更新重试");
  },
);

it.each(["    ## 0.5.0", "```\n## 0.5.0\n```", "## 0.5.0 的兼容说明", "## 0.5.01"])(
  "preserves code and headings that are not the exact leading version: %s",
  (text) => {
    const { container } = renderWithProviders(<ReleaseNotes version="0.5.0" text={text} />, {
      api: createFakeApi(testData),
    });
    expect(container.textContent).toContain("0.5.0");
  },
);

it.each(["zh", "en"] as const)("shows only the generated %s section", (locale) => {
  const sha = "a".repeat(40);
  const summary = validateSummary(
    {
      items: [
        {
          title: "更新重试",
          text: "支持重试。",
          titleEn: "Retry updates",
          textEn: "Retry after a failure.",
          commits: [sha],
        },
      ],
      excluded: [],
    },
    [{ sha, title: "Retry updates", prs: [] }],
  );
  const { container } = renderWithProviders(
    <ReleaseNotes version="0.5.0" text={renderSummary("0.5.0", summary)} />,
    { api: createFakeApi(testData), locale },
  );
  expect(container.textContent?.trim()).toBe(
    locale === "zh" ? "更新重试：支持重试。" : "Retry updates: Retry after a failure.",
  );
});

it("falls back to English for an empty Chinese section", () => {
  const { container } = renderWithProviders(
    <ReleaseNotes
      version="0.5.0"
      text={"## 0.5.0\r\n\r\n### 简体中文\r\n\r\n### English\r\n\r\n- Retry updates"}
    />,
    { api: createFakeApi(testData) },
  );
  expect(container.textContent?.trim()).toBe("Retry updates");
});

it("keeps unstructured manual notes even when a later heading names a language", () => {
  const { container } = renderWithProviders(
    <ReleaseNotes version="0.5.0" text={"## 0.5.0\n\nFirst paragraph\n\n### English\n\nSecond paragraph"} />,
    { api: createFakeApi(testData) },
  );
  expect(container.textContent).toContain("First paragraph");
  expect(container.textContent).toContain("Second paragraph");
});

it("ignores language markers inside fenced code and keeps the remaining section", () => {
  const { container } = renderWithProviders(
    <ReleaseNotes
      version="0.5.0"
      text={"### 简体中文\n\n示例\n\n```\n### English\n```\n\n最后一行\n\n### English\n\nExample"}
    />,
    { api: createFakeApi(testData) },
  );
  expect(container.textContent).toContain("最后一行");
  expect(container.textContent).not.toContain("Example");
});

it.each(["zh", "en"] as const)("resolves shared Markdown references in %s", (locale) => {
  const text = "### 简体中文\n\n[帮助][help]\n\n### English\n\n[Help][help]\n\n[help]: https://example.com";
  const { container } = renderWithProviders(<ReleaseNotes version="0.5.0" text={text} />, {
    api: createFakeApi(testData),
    locale,
  });
  expect(container.querySelector("a")?.getAttribute("href")).toBe("https://example.com");
  expect(container.textContent?.trim()).toBe(locale === "zh" ? "帮助" : "Help");
});

it.each([
  "---",
  "<!-- pending -->\n\n---",
  "> ---",
  "-",
  ">",
  "![hidden](https://example.com/image.png)",
  "<!-- 待翻译 -->",
  "[help]: https://example.com",
  "<!-- TODO -->\n\n<!-- Pending -->",
])("falls back when the preferred section contains only hidden Markdown (%s)", (hidden) => {
  const text = `### 简体中文\n\n${hidden}\n\n### English\n\n- Retry updates`;
  const { container } = renderWithProviders(<ReleaseNotes version="0.5.0" text={text} />, {
    api: createFakeApi(testData),
  });
  expect(container.textContent?.trim()).toBe("Retry updates");
});

it("keeps a literal comment in fenced code as visible content", () => {
  const text = "### 简体中文\n\n~~~\n<!-- visible -->\n~~~\n\n### English\n\nExample";
  const { container } = renderWithProviders(<ReleaseNotes version="0.5.0" text={text} />, {
    api: createFakeApi(testData),
  });
  expect(container.textContent).toContain("<!-- visible -->");
  expect(container.textContent).not.toContain("Example");
});

it("retains the preferred section when a separator is followed by readable nested text", () => {
  const text = "### 简体中文\n\n---\n\n- **修复更新**\n\n### English\n\nRetry updates";
  const { container } = renderWithProviders(<ReleaseNotes version="0.5.0" text={text} />, {
    api: createFakeApi(testData),
  });
  expect(container.textContent?.trim()).toBe("修复更新");
});
