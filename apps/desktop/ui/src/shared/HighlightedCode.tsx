import { getHighlighterIfLoaded } from "@pierre/diffs";
import { useMemo, type ReactNode } from "react";
import { syntaxMaxLineLength, type SyntaxLanguage } from "../lib/syntax";
import { syntaxTheme } from "./pierreTheme";
import { useSyntaxLanguage } from "./useSyntaxLanguage";

export default function HighlightedCode({ text, language }: { text: string; language: SyntaxLanguage }) {
  const loaded = useSyntaxLanguage(language);
  const children = useMemo(() => {
    if (loaded === "text") return text;
    const highlighter = getHighlighterIfLoaded({ theme: syntaxTheme, lang: loaded });
    if (!highlighter) return text;
    let tokens: ReturnType<typeof highlighter.codeToTokens>["tokens"];
    try {
      tokens = highlighter.codeToTokens(text, {
        lang: loaded,
        theme: syntaxTheme,
        tokenizeMaxLineLength: syntaxMaxLineLength,
        // Match Pierre File/Diff: Shiki silently returns partial tokens on a soft timeout.
        tokenizeTimeLimit: 0,
      }).tokens;
    } catch {
      return text;
    }
    const result: ReactNode[] = [];
    let end = 0;
    for (const token of tokens.flat()) {
      // Token offsets let the authored separators (including CRLF) survive unchanged.
      if (
        token.offset < end ||
        text.slice(token.offset, token.offset + token.content.length) !== token.content
      )
        return text;
      result.push(text.slice(end, token.offset));
      result.push(
        <span key={token.offset} style={{ color: token.color }}>
          {token.content}
        </span>,
      );
      end = token.offset + token.content.length;
    }
    result.push(text.slice(end));
    return result;
  }, [loaded, text]);
  return <code className={`language-${language}`}>{children}</code>;
}
