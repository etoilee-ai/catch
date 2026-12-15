import type { Html, Parent, Root } from "mdast";
import { defaultTreeAdapter, parseFragment, type Token } from "parse5";

/** Removes authoring comments before Streamdown turns raw HTML into literal text. */
export function hideMarkdownComments() {
  return (tree: Root) => stripCommentsInBlocks(tree);
}

function stripCommentsInBlocks(parent: Parent) {
  if (parent.type === "paragraph" || parent.type === "heading" || parent.type === "tableCell") {
    // Inline tags can span multiple phrasing nodes within one Markdown block.
    if (stripHtmlComments(htmlFragments(parent))) removeEmptyHtml(parent);
    return;
  }
  parent.children = parent.children.filter((node) => {
    if (node.type === "html") {
      return !stripHtmlComments([node]) || node.value.trim() !== "";
    }
    if ("children" in node) stripCommentsInBlocks(node);
    return true;
  });
}

function stripHtmlComments(fragments: Html[]): boolean {
  const source = fragments.map((fragment) => fragment.value).join("\n");
  if (!source.includes("<!--")) return false;
  const comments = commentLocations(source);
  if (comments.length === 0) return false;

  let offset = 0;
  let index = 0;
  for (const fragment of fragments) {
    const end = offset + fragment.value.length;
    let start = offset;
    let kept = "";
    for (let comment = comments[index]; comment && comment.startOffset < end; comment = comments[index]) {
      kept += source.slice(start, Math.max(start, comment.startOffset));
      start = Math.max(start, Math.min(end, comment.endOffset));
      if (comment.endOffset > end) break;
      index++;
    }
    if (start > offset) fragment.value = kept + source.slice(start, end);
    offset = end + 1;
  }
  return true;
}

function htmlFragments(parent: Parent): Html[] {
  return parent.children.flatMap((node) =>
    node.type === "html" ? [node] : "children" in node ? htmlFragments(node) : [],
  );
}

function commentLocations(source: string): Token.Location[] {
  const comments: Token.Location[] = [];
  parseFragment(source, {
    sourceCodeLocationInfo: true,
    treeAdapter: {
      ...defaultTreeAdapter,
      setNodeSourceCodeLocation(node, location) {
        defaultTreeAdapter.setNodeSourceCodeLocation(node, location);
        if (
          location &&
          defaultTreeAdapter.isCommentNode(node) &&
          source.startsWith("<!--", location.startOffset)
        ) {
          comments.push(location);
        }
      },
    },
  });
  return comments;
}

function removeEmptyHtml(parent: Parent) {
  parent.children = parent.children.filter((node) => {
    if ("children" in node) removeEmptyHtml(node);
    return node.type !== "html" || node.value.trim() !== "";
  });
}
