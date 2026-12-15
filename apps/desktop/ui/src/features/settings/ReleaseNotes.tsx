import { Lexer } from "marked";

import { MarkdownContent } from "../../shared/MarkdownContent";
import { ExternalLinkProblem, useExternalLink } from "../../widgets/ExternalLink";

const elements = ["p", "strong", "em", "code", "ul", "ol", "li", "br", "h4", "h5", "h6", "a"];

export function ReleaseNotes({ text, version }: { text: string; version: string }) {
  const { openLink, problem } = useExternalLink();
  const body = withoutVersionHeading(text, version);
  return (
    <>
      <MarkdownContent text={body} allowedElements={elements} onOpenLink={openLink} />
      <ExternalLinkProblem problem={problem} />
    </>
  );
}
function withoutVersionHeading(text: string, version: string): string {
  // Parse a heading rather than matching raw lines, so code and other authored text stay intact.
  // Marked normalizes CRLF before tokenizing; offsets must refer to the same normalized source.
  const normalized = text.replace(/\r\n?/gu, "\n");
  let offset = 0;
  for (const token of Lexer.lex(normalized)) {
    if (token.type === "space") {
      offset += token.raw.length;
      continue;
    }
    if (token.type === "heading" && (token.text === version || token.text === `v${version}`))
      return normalized.slice(offset + token.raw.length);
    break;
  }
  return text;
}
