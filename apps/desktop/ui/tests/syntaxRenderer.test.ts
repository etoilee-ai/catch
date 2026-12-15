// @vitest-environment node
import { getSharedHighlighter } from "@pierre/diffs";
import { expect, it } from "vitest";
import { syntaxTheme } from "../src/shared/pierreTheme";
import { syntaxLanguages } from "../src/lib/syntax";

const samples = {
  typescript: 'const title: string = "中文";',
  tsx: 'const node = <div title="中文" />;',
  javascript: 'const title = "中文";',
  json: '{"title": "中文", "count": 42}',
  rust: 'fn main() { let title = "中文"; }',
  python: 'def main():\n  return "中文"',
  shellscript: 'echo "中文"',
  markdown: "# 中文\n[方案](https://example.test)",
  css: ".note { color: red; }",
  html: '<div title="中文"><style>.x{color:red}</style><script>const x=1;</script></div>',
  yaml: 'title: "中文"',
  toml: 'title = "中文"',
  diff: "- old\n+ 中文",
};

it.each(syntaxLanguages)("loads only the JS engine and tokenizes %s with the shared theme", async (lang) => {
  const highlighter = await getSharedHighlighter({
    themes: [syntaxTheme],
    langs: [lang],
    preferredHighlighter: "shiki-js",
  });
  const { tokens } = highlighter.codeToTokens(samples[lang], { lang, theme: syntaxTheme });
  expect(
    tokens
      .flat()
      .some(
        (token) =>
          token.color?.includes("--color-syntax-") ||
          token.color?.includes("--color-diff-") ||
          token.color?.includes("--color-danger"),
      ),
  ).toBe(true);
  expect(
    tokens
      .flat()
      .map((token) => token.content)
      .join(""),
  ).toBe(samples[lang].replace(/\n/g, ""));
});
