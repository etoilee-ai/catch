import { getHighlighterIfLoaded, getSharedHighlighter } from "@pierre/diffs";
import { useEffect, useState } from "react";
import type { SyntaxLanguage } from "../lib/syntax";
import { syntaxTheme } from "./pierreTheme";

/** Keep readable text mounted until its grammar is ready; a failed chunk stays plain. */
export function useSyntaxLanguage(language: SyntaxLanguage | "text") {
  const [ready, setReady] = useState<SyntaxLanguage | "text" | undefined>(() =>
    getHighlighterIfLoaded({ theme: syntaxTheme, lang: language }) ? language : undefined,
  );
  useEffect(() => {
    if (language === "text") return;
    let active = true;
    void getSharedHighlighter({
      themes: [syntaxTheme],
      langs: [language],
      preferredHighlighter: "shiki-js",
    }).then(
      () => {
        if (active) setReady(language);
      },
      () => {
        if (active) setReady(undefined);
      },
    );
    return () => {
      active = false;
    };
  }, [language]);
  return ready === language ? language : "text";
}
