import { decodeString } from "micromark-util-decode-string";
import type { Element, Root } from "hast";

export type MarkdownLocation = { index: number; term: string };

// Indexed excerpts replace each whitespace scalar with one space. All White_Space scalars
// occupy one UTF-16 code unit, so these offsets still map to the original DOM nodes.
export function excerptText(text: string) {
  return text.replace(/\p{White_Space}/gu, " ");
}

const blocks = new Set(["p", "pre", "li", "h1", "h2", "h3", "h4", "h5", "h6", "td", "th"]);

// Use the parser's source positions, not the ordinal of a word in the whole rendered page.
// A link destination, a comment or a list marker can disappear entirely during rendering.
export function markSourceLocation(source: string, { index, term }: MarkdownLocation) {
  return () => (tree: Root) => {
    function visit(parent: Root | Element, block?: Element, offset = 0): number {
      const initial = offset;
      for (const node of parent.children) {
        // MarkdownContent renders an image as its alternative text, with no DOM image node.
        if (node.type === "element" && node.tagName === "img") {
          const alt = node.properties.alt;
          if (typeof alt !== "string") continue;
          const start = node.position?.start.offset;
          const end = node.position?.end.offset;
          if (start !== undefined && end !== undefined && index >= start + 2 && index < end) {
            const prefix = source.slice(start + 2, index);
            const label = excerptText(decodeString(prefix));
            const at = excerptText(alt).startsWith(label + term) ? label.length : -1;
            if (at >= 0) node.properties.dataExcerptOffset = at;
          }
          offset += alt.length;
          continue;
        }
        if (node.type === "element") {
          const own = blocks.has(node.tagName);
          offset += visit(node, own ? node : block, own ? 0 : offset);
          continue;
        }
        if (node.type !== "text") continue;
        const pos =
          node.position ??
          (parent.type === "element" && parent.tagName === "code" ? parent.position : undefined);
        let start = pos?.start.offset;
        // The language line of a code fence is absent from the rendered code.
        if (
          start !== undefined &&
          block?.tagName === "pre" &&
          /^[~`]{3}/u.test(source.slice(start, start + 3))
        ) {
          const newline = source.indexOf("\n", start);
          if (newline < 0 || index <= newline) continue;
          start = newline + 1;
        }
        const end = pos?.end.offset;
        if (
          block &&
          start !== undefined &&
          end !== undefined &&
          start <= index &&
          index + term.length <= end
        ) {
          const code = parent.type === "element" && parent.tagName === "code";
          const at = renderedOffset(node.value, source.slice(start, index), term, code);
          if (at >= 0) block.properties.dataExcerptOffset = offset + at;
        }
        offset += node.value.length;
      }
      return offset - initial;
    }
    visit(tree);
  };
}

// Decode escapes and references exactly as the Markdown parser does for prose. Literal code
// keeps both, but its source can include backticks and indentation absent from the rendered text.
function renderedOffset(value: string, before: string, term: string, code: boolean) {
  const visible = excerptText(value);
  const prefix = excerptText(code ? before : decodeString(before));
  if (visible.startsWith(prefix + term)) return prefix.length;
  // A continuation line can lose its quote marker or list indentation. Count earlier
  // occurrences in the decoded node prefix only, never in an unrelated paragraph.
  if (!code && !/[\r\n]/u.test(before)) return -1;
  let at = visible.indexOf(term);
  for (let i = prefix.indexOf(term); i >= 0 && at >= 0; i = prefix.indexOf(term, i + term.length)) {
    at = visible.indexOf(term, at + term.length);
  }
  return at;
}
