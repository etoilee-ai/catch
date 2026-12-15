import { useMemo, useState } from "react";
import { errorDetail, errorMessage } from "../api";
import { defineMessages, useLocale, useMessages } from "../lib/i18n";
import { syntaxLanguage } from "../lib/syntax";
import { Button } from "../shared/Button";
import { Icon } from "../shared/Icon";
import { CopyButton } from "../shared/CopyButton";
import { type CodeFrameProps, MarkdownCodeText } from "../shared/MarkdownCode";
import { useNarrowLibrary } from "./LibraryControls";
import { ProblemText, useCopyText } from "./ProblemText";
import "./LibraryCode.css";

const messages = defineMessages(
  {
    expand: (n: number) => "展开全部 " + n + " 行",
    collapse: "收起代码",
    code: "代码",
    wrap: "自动换行",
    copy: "复制代码",
  },
  {
    expand: (n: number) => "Show all " + n + " lines",
    collapse: "Collapse code",
    code: "Code",
    wrap: "Wrap lines",
    copy: "Copy code",
  },
);
const names = {
  typescript: "TypeScript",
  javascript: "JavaScript",
  json: "JSON",
  python: "Python",
  rust: "Rust",
  css: "CSS",
  html: "HTML",
  yaml: "YAML",
  toml: "TOML",
  tsx: "TSX",
  markdown: "Markdown",
  shellscript: "Shell",
  diff: "Diff",
};

export function renderLibraryCode(props: CodeFrameProps) {
  return <LibraryCode {...props} />;
}
export function renderCompactCode(props: CodeFrameProps) {
  return <LibraryCode {...props} compact />;
}

// Count source lines, excluding a final newline, without splitting a large block into an array.
function previewOf(text: string) {
  let lines = text.endsWith("\n") ? 0 : 1;
  for (let at = text.indexOf("\n"); at !== -1; at = text.indexOf("\n", at + 1)) lines++;
  if (lines <= 20) return;
  return { lines, preview: text.split(/\r?\n/u, 8).join("\n") };
}

function LibraryCode({ text, label, children, compact }: CodeFrameProps & { compact?: boolean }) {
  const fold = useMemo(() => (compact ? previewOf(text) : undefined), [compact, text]);
  const t = useMessages(messages);
  const locale = useLocale();
  const copy = useCopyText();
  const narrow = useNarrowLibrary();
  const [choice, setChoice] = useState<boolean>();
  const wrap = choice ?? narrow;
  const language = syntaxLanguage(label);
  return (
    <div className="library-code" data-wrap={wrap}>
      <div data-code-tools="">
        <span>{language === "text" ? label || t.code : names[language]}</span>
        <Button
          small
          variant="ghost"
          aria-pressed={wrap}
          onClick={() => setChoice(!wrap)}
          icon={
            <Icon size={14}>
              <path d="M3 6h18M3 12h13a4 4 0 0 1 0 8h-3m3-3-3 3 3 3M3 18h5" />
            </Icon>
          }
        >
          {t.wrap}
        </Button>
        <CopyButton
          label={t.copy}
          showLabel
          text={text}
          onCopy={copy}
          renderFailure={(error) => (
            <ProblemText detail={errorDetail(error)}>{errorMessage(error, locale)}</ProblemText>
          )}
        />
      </div>
      {fold ? (
        <>
          <span data-code-preview="" data-code-tools="">
            <MarkdownCodeText label={label} text={fold.preview}>
              <code>{fold.preview}</code>
            </MarkdownCodeText>
          </span>
          <details data-code-fold="">
            <summary data-code-tools="">
              <Icon size={14}>
                <path d="m6 9 6 6 6-6" />
              </Icon>
              <span>{t.expand(fold.lines)}</span>
              <span>{t.collapse}</span>
            </summary>
            {children}
          </details>
        </>
      ) : (
        children
      )}
    </div>
  );
}
