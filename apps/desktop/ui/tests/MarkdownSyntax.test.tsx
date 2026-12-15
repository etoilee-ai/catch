import { cleanup, render as renderUI, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { MarkdownContent } from "../src/shared/MarkdownContent";

import { LocaleProvider } from "../src/lib/LocaleProvider";
import type { ReactNode } from "react";
const render = (ui: ReactNode) =>
  renderUI(ui, {
    wrapper: ({ children }) => <LocaleProvider systemLanguage="zh">{children}</LocaleProvider>,
  });
afterEach(cleanup);
const code = 'const message = "中文 <img src=x>";\n// 保留注释\n';
it("highlights fenced code while retaining the authored text and inert HTML", async () => {
  const { container } = render(<MarkdownContent text={`\`\`\`js\n${code}\`\`\``} />);
  await waitFor(() =>
    expect(container.querySelector('pre code span[style*="token-keyword"]')).not.toBeNull(),
  );
  expect(container.querySelector("pre code")?.textContent).toBe(code);
  expect(container.querySelector("img")).toBeNull();
});
it("keeps streaming code plain, then highlights the completed message", async () => {
  const text = `\`\`\`js\n${code}\`\`\``;
  const { container, rerender } = render(<MarkdownContent text={text} streaming />);
  expect(container.querySelector("pre code span[style]")).toBeNull();
  rerender(<MarkdownContent text={text} />);
  await waitFor(() => expect(container.querySelector("pre code span[style]")).not.toBeNull());
});
it.each(["cpp", "unknown", ""])("keeps unsupported fence %s plain", (lang) => {
  const { container } = render(<MarkdownContent text={`\`\`\`${lang}\n${code}\`\`\``} />);
  expect(container.querySelector("pre code")?.textContent).toBe(code);
  expect(container.querySelector("pre code span[style]")).toBeNull();
});
it("does not tokenize oversized code or folded previews", () => {
  const text = `\`\`\`js\n${code.repeat(2000)}\`\`\``;
  const { container, rerender } = render(<MarkdownContent text={text} />);
  expect(container.querySelector("pre code span[style]")).toBeNull();
  rerender(<MarkdownContent text={text} preview />);
  expect(container.querySelector("pre")).toBeNull();
});

it.each(['const x = "汉👩‍💻é🙂";\r\n\t// 注释\r\n', "const x=1;\rconst y=2;\r", "const x=1;\n\n"])(
  "keeps raw separators in highlighted text: %j",
  async (text) => {
    const { default: HighlightedCode } = await import("../src/shared/HighlightedCode");
    const { container } = render(<HighlightedCode text={text} language="javascript" />);
    await waitFor(() => expect(container.querySelector("span[style]")).not.toBeNull());
    expect(container.textContent).toBe(text);
  },
);

it("keeps complete tokens when a cold grammar scan exceeds the soft time limit", async () => {
  const { getSharedHighlighter } = await import("@pierre/diffs");
  const { syntaxTheme } = await import("../src/shared/pierreTheme");
  const { default: HighlightedCode } = await import("../src/shared/HighlightedCode");
  await getSharedHighlighter({
    themes: [syntaxTheme],
    langs: ["javascript"],
    preferredHighlighter: "shiki-js",
  });
  let elapsed = 0;
  const clock = vi.spyOn(Date, "now").mockImplementation(() => (elapsed += 600));
  try {
    const text = "const stream = createReadStream(path);";
    const { container } = render(<HighlightedCode text={text} language="javascript" />);
    expect(container.textContent).toBe(text);
    expect(container.querySelector('span[style*="token-keyword"]')?.textContent).toBe("const");
  } finally {
    clock.mockRestore();
  }
});
