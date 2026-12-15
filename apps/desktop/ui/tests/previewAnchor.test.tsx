import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { LocaleProvider } from "../src/lib/LocaleProvider";
import { MarkdownContent } from "../src/shared/MarkdownContent";
import { previewHit, previewLocation } from "../src/widgets/previewLocation";

afterEach(cleanup);
function locate(text: string, snippet: string, term: string) {
  const start = snippet.indexOf(term);
  const body = { snippet, highlights: [[start, start + term.length]] as [number, number][] };
  const target = previewLocation(text, body);
  const { container } = render(
    <LocaleProvider systemLanguage="zh">
      <MarkdownContent className="preview-doc" text={text} location={target} />
    </LocaleProvider>,
  );
  return previewHit(container, target);
}
it("follows the indexed word past earlier Cyrillic substrings and inserted identical words", () => {
  const text = "котик\n\nкот\n\n## Заголовок\n\nздесь **кот**.";
  const hit = locate(text, "…здесь **кот**.", "кот");
  expect(hit?.block.textContent).toBe("здесь кот.");
  expect(hit?.range.toString()).toBe("кот");
});
it("uses the indexed offset within a single paragraph, including preceding inline formatting", () => {
  const hit = locate("**текст** котик и кот.", "… и кот.", "кот");
  expect(hit?.range.startOffset).toBe(" котик и ".length);
});
it("does not substitute a later visible occurrence for a hidden URL", () => {
  expect(locate("[label](https://host/cat)\n\ncat", "…host/cat)…", "cat")).toBeUndefined();
});
it("locates a phrase after a soft line break in rendered Markdown", () => {
  expect(locate("## Heading\n\nSafari\n上", "…Safari 上", "Safari 上")?.range.toString()).toBe("Safari\n上");
});

it("uses the code text rather than counting the fence's language as visible text", () => {
  const text = "```rust\nrust\n```";
  expect(locate(text, "… rust …", "rust")?.range.toString()).toBe("rust");
});
it("maps a hit in inline code after emphasis", () => {
  const hit = locate("**earlier** `cat`", "… `cat`", "cat");
  expect(hit?.range.toString()).toBe("cat");
});

it("counts decoded character references before the indexed occurrence", () => {
  const hit = locate("&#99;atdog cat", "…dog cat", "cat");
  expect(hit?.range.startOffset).toBe("catdog ".length);
});

it("keeps character references literal inside code", () => {
  const hit = locate("`&#99;atdog cat`", "…dog cat…", "cat");
  expect(hit?.range.startOffset).toBe("&#99;atdog ".length);
});

it("counts ImageAlt's visible text before a later hit", () => {
  const hit = locate("![diagram](image.png) target", "…png) target", "target");
  expect(hit?.range.toString()).toBe("target");
});

it("locates a word in the image label, including preceding character references", () => {
  const hit = locate("![A &amp; diagram](image.png)", "…diagram…", "diagram");
  expect(hit?.range.toString()).toBe("diagram");
});

it("keeps the destination unanchored even when its text repeats in the label", () => {
  expect(locate("![diagram](diagram.png)", "…(diagram.png)", "diagram")).toBeUndefined();
});

it.each(["> first\n> cat", "- first\n  cat", "> &#99;atdog\n> cat"])(
  "keeps the source occurrence across a Markdown continuation in %j",
  (text) => {
    const hit = locate(text, text.replace("\n", " "), "cat");
    expect(hit?.range.toString()).toBe("cat");
    expect(hit?.range.startOffset).toBe(hit?.range.startContainer.textContent?.lastIndexOf("cat"));
  },
);
