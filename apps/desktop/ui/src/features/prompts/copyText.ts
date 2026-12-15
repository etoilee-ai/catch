import { Lexer, type MarkedToken } from "marked";

/** Removes a single outer emphasis wrapper when its contents are an ordinary line of text. */
export function promptCopyText(source: string): string {
  if (!/^[*_]/u.test(source) || /[\r\n\u2028\u2029]/u.test(source)) return source;

  const [paragraph] = Lexer.lex(source) as MarkedToken[];
  if (paragraph?.type !== "paragraph" || paragraph.raw !== source) return source;
  const [emphasis] = paragraph.tokens;
  if ((emphasis?.type !== "em" && emphasis?.type !== "strong") || emphasis.raw !== source) {
    return source;
  }

  const text = emphasis.text;
  // Template variables can be ordinary Markdown text. Also check the unwrapped line as a block:
  // removing emphasis around a heading or list marker would give that marker a new meaning.
  if (/[{}]/u.test(text)) return source;
  const [plain] = Lexer.lex(text) as MarkedToken[];
  return plain?.type === "paragraph" &&
    plain.raw === text &&
    plain.tokens.every((token) => token.type === "text")
    ? text
    : source;
}
