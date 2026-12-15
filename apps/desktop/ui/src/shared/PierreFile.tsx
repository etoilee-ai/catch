import { VirtualizedFile } from "@pierre/diffs";
import { File, Virtualizer, type FileOptions } from "@pierre/diffs/react";
import { useCallback, useMemo, useRef } from "react";

import { canHighlight, fileSyntaxLanguage, syntaxMaxLineLength } from "../lib/syntax";
import { useSyntaxLanguage } from "./useSyntaxLanguage";
import { syntaxTheme } from "./pierreTheme";

export interface PlainFilePreviewProps {
  path: string;
  text: string;
  firstLine?: number;
  selectedLine?: number | null;
  wrap?: boolean;
}

export default function PierreFile({
  path,
  text,
  firstLine = 1,
  selectedLine,
  wrap = false,
}: PlainFilePreviewProps) {
  const requested = useMemo(() => (canHighlight(text) ? fileSyntaxLanguage(path) : "text"), [path, text]);
  const lang = useSyntaxLanguage(requested);
  const file = useMemo(() => ({ name: path, contents: text, lang }), [path, text, lang]);
  const selection = useMemo(() => {
    if (selectedLine == null) return null;
    const line = selectedLine - firstLine + 1;
    return { start: line, end: line };
  }, [selectedLine, firstLine]);
  const initialized = useRef<typeof file | null>(null);
  const frame = useRef(0);
  const onPostRender = useCallback<NonNullable<FileOptions<undefined, undefined>["onPostRender"]>>(
    (node, instance, phase) => {
      if (phase === "unmount") {
        cancelAnimationFrame(frame.current);
        initialized.current = null;
        return;
      }
      if (firstLine !== 1) {
        for (const number of node.shadowRoot?.querySelectorAll<HTMLElement>("[data-column-number]") ?? []) {
          const label = number.querySelector("[data-line-number-content]");
          if (label) label.textContent = String(Number(number.dataset.columnNumber) + firstLine - 1);
        }
      }
      const row = node.shadowRoot?.querySelector("[data-line]");
      if (
        row &&
        (initialized.current?.name !== path || initialized.current?.contents !== text) &&
        instance instanceof VirtualizedFile
      ) {
        // Scrolling or highlighting can detach this row before the next frame.
        const lineHeight = Number.parseFloat(getComputedStyle(row).lineHeight);
        if (!Number.isFinite(lineHeight) || lineHeight <= 0) return;
        initialized.current = file;
        // The parent Virtualizer attaches its scroll root after the child's first render.
        cancelAnimationFrame(frame.current);
        frame.current = requestAnimationFrame(() => {
          instance.setMetrics({ lineHeight });
          if (selection) instance.scrollToLine(selection.start, "center", () => {});
        });
      }
    },
    [file, path, text, firstLine, selection],
  );
  return (
    <Virtualizer className="plain-file-scroll">
      <File
        className="plain-file"
        file={file}
        selectedLines={selection}
        disableWorkerPool
        options={{
          theme: syntaxTheme,
          preferredHighlighter: "shiki-js",
          tokenizeMaxLineLength: syntaxMaxLineLength,
          disableFileHeader: true,
          overflow: wrap ? "wrap" : "scroll",
          onPostRender,
          unsafeCSS: "[data-selected-line] { background-color: var(--color-selected); }",
        }}
      />
    </Virtualizer>
  );
}
