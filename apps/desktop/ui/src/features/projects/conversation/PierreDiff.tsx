import { i18n, processFile } from "@pierre/diffs";
import { FileDiff as PierreFileDiff } from "@pierre/diffs/react";
import type { FileDiffBlock, FileDiffComparison } from "./fileDiffModel";

import { useLayoutEffect, useMemo } from "react";
import { useLocale, useMessages } from "../../../lib/i18n";
import { messages } from "./messages";

import { canHighlight, fileSyntaxLanguage, syntaxMaxLineLength } from "../../../lib/syntax";
import { useSyntaxLanguage } from "../../../shared/useSyntaxLanguage";
import { syntaxTheme } from "../../../shared/pierreTheme";

export default function PierreDiff({
  edit,
  comparison,
}: {
  edit: FileDiffBlock;
  comparison: FileDiffComparison;
}) {
  const locale = useLocale();
  const t = useMessages(messages);
  useLayoutEffect(() => {
    i18n.set({ locale, messages: { noNewlineAtEndOfFile: t.diffNoNewline } });
  }, [locale, t.diffNoNewline]);
  const requested = useMemo(
    () => (comparison?.patch && canHighlight(comparison.patch) ? fileSyntaxLanguage(edit.path) : "text"),
    [comparison, edit.path],
  );
  const lang = useSyntaxLanguage(requested);
  const diff = useMemo(() => {
    if (!comparison?.patch) return undefined;
    // Unchanged regions stay collapsed, so parse only the bounded patch hunks.
    const parsed = processFile(comparison.patch);
    if (parsed) parsed.lang = lang;
    return parsed;
  }, [comparison, lang]);
  if (!diff)
    return (
      <div className="file-diff-fallback">
        <p>{t.diffTooComplex}</p>
        <strong>{t.old}</strong>
        <pre>{edit.old_text ?? ""}</pre>
        <strong>{t.next}</strong>
        <pre>{edit.new_text}</pre>
      </div>
    );
  return (
    <PierreFileDiff
      className="file-diff"
      fileDiff={diff}
      disableWorkerPool
      options={{
        theme: syntaxTheme,
        preferredHighlighter: "shiki-js",
        tokenizeMaxLineLength: syntaxMaxLineLength,
        diffStyle: "unified",
        diffIndicators: "classic",
        disableFileHeader: true,
        lineDiffType: "word-alt",
        hunkSeparators: "simple",
        overflow: "wrap",
      }}
    />
  );
}
