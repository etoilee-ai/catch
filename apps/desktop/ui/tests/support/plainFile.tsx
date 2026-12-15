import type { PlainFilePreviewProps } from "../../src/shared/PlainFilePreview";

// JSDOM does not lay out Pierre's virtual viewport. Browser tests cover the real renderer.
export default function PlainFile({ text, selectedLine, firstLine = 1 }: PlainFilePreviewProps) {
  const pieces = selectedLine == null ? null : referenceLine(text, selectedLine - firstLine + 1);
  return (
    <pre>
      {pieces ? (
        <>
          {pieces.before}
          <mark data-reference-line={selectedLine}>{pieces.line}</mark>
          {pieces.after}
        </>
      ) : (
        text
      )}
    </pre>
  );
}

/** Returns original UTF-16 slices; line endings remain exact and no per-line DOM is needed. */
function referenceLine(text: string, line: number): { before: string; line: string; after: string } {
  let start = 0;
  let current = 1;
  for (let index = 0; index <= text.length; index++) {
    if (index !== text.length && text[index] !== "\r" && text[index] !== "\n") continue;
    if (current === line)
      return { before: text.slice(0, start), line: text.slice(start, index), after: text.slice(index) };
    if (text[index] === "\r" && text[index + 1] === "\n") index++;
    start = index + 1;
    current++;
  }
  return { before: text, line: "", after: "" };
}
