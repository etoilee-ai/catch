import type { Root, RootContent } from "mdast";
import { useCallback } from "react";

import { defineMessages, type Locale, useLocale } from "../../lib/i18n";
import { MarkdownContent } from "../../shared/MarkdownContent";
import { ExternalLinkProblem, useExternalLink } from "../../widgets/ExternalLink";

const elements = ["p", "strong", "em", "code", "ul", "ol", "li", "br", "h4", "h5", "h6", "a"];

export function ReleaseNotes({ text, version }: { text: string; version: string }) {
  const { openLink, problem } = useExternalLink();
  const locale = useLocale();
  const selectNotes = useCallback((tree: Root) => localizeNotes(tree, version, locale), [version, locale]);
  return (
    <>
      <MarkdownContent
        key={locale}
        text={text}
        transformMarkdown={selectNotes}
        allowedElements={elements}
        onOpenLink={openLink}
      />
      <ExternalLinkProblem problem={problem} />
    </>
  );
}

// These top-level headings are also the language labels on GitHub Releases.
const headings = defineMessages({ label: "简体中文" }, { label: "English" });

function headingText(node: RootContent | undefined) {
  if (node?.type !== "heading" || node.children.length !== 1) return undefined;
  const [child] = node.children;
  return child?.type === "text" ? child.value : undefined;
}

// Only text and code survive the card's Markdown allowlist as readable leaves.
// Look through containers so an empty list or a quoted rule cannot suppress fallback.
function hasContent(node: RootContent): boolean {
  if (node.type === "text" || node.type === "code" || node.type === "inlineCode")
    return node.value.trim().length > 0;
  if (node.type === "footnoteReference") return true;
  return "children" in node && node.children.some(hasContent);
}

function localizeNotes(tree: Root, version: string, locale: Locale) {
  const title = headingText(tree.children[0]);
  if (title === version || title === `v${version}`) tree.children.shift();

  // Work on parsed, visible blocks. Links may refer to definitions in either section.
  const definitions: RootContent[] = [];
  const sections: Partial<Record<Locale, RootContent[]>> = {};
  let current: RootContent[] | undefined;
  for (const node of tree.children) {
    if (node.type === "definition" || node.type === "footnoteDefinition") {
      definitions.push(node);
      continue;
    }
    if (node.type === "heading" && node.depth === 3) {
      const label = headingText(node);
      const language = label === headings.zh.label ? "zh" : label === headings.en.label ? "en" : undefined;
      if (language) {
        if (sections[language]) return;
        current = [];
        sections[language] = current;
        continue;
      }
    }
    // Preserve unstructured manual notes, even if a later heading names a language.
    if (!current) return;
    current.push(node);
  }
  const selected = [sections[locale], sections.en, sections.zh].find((section) => section?.some(hasContent));
  if (current) tree.children = [...(selected ?? []), ...definitions];
}
