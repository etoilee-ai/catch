import { Lexer } from "marked";

import { defineMessages, type Locale, useLocale } from "../../lib/i18n";
import { MarkdownContent } from "../../shared/MarkdownContent";
import { ExternalLinkProblem, useExternalLink } from "../../widgets/ExternalLink";

const elements = ["p", "strong", "em", "code", "ul", "ol", "li", "br", "h4", "h5", "h6", "a"];

export function ReleaseNotes({ text, version }: { text: string; version: string }) {
  const { openLink, problem } = useExternalLink();
  const body = localizedNotes(text, version, useLocale());
  return (
    <>
      <MarkdownContent text={body} allowedElements={elements} onOpenLink={openLink} />
      <ExternalLinkProblem problem={problem} />
    </>
  );
}

// These top-level headings are also the language labels on GitHub Releases.
const headings = defineMessages({ label: "简体中文" }, { label: "English" });

function localizedNotes(text: string, version: string, locale: Locale): string {
  // Match only top-level headings, never heading-like lines inside code or quotes.
  const tokens = Lexer.lex(text);
  const first = tokens.findIndex((token) => token.type !== "space");
  const heading = tokens[first];
  const hasVersion =
    heading?.type === "heading" && (heading.text === version || heading.text === `v${version}`);
  const body = hasVersion ? tokens.slice(first + 1) : tokens;
  const original = () => (hasVersion ? body.map((token) => token.raw).join("") : text);
  const sections: Partial<Record<Locale, string>> = {};
  let current: Locale | undefined;
  for (const token of body) {
    if (token.type === "heading" && token.depth === 3) {
      const language =
        token.text === headings.zh.label ? "zh" : token.text === headings.en.label ? "en" : undefined;
      if (language) {
        if (sections[language] !== undefined) return original();
        current = language;
        sections[current] = "";
        continue;
      }
    }
    // Preserve unstructured manual notes, even if a later heading names a language.
    if (current) sections[current] += token.raw;
    else if (token.type !== "space") return original();
  }
  return sections[locale]?.trimEnd() || sections.en?.trimEnd() || sections.zh?.trimEnd() || original();
}
