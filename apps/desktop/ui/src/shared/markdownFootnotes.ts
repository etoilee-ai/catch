import type { Element, Root } from "hast";

const footnoteId = /^user-content-(?:fn(?:ref)?-.+|footnote-label)$/u;

/** Each Markdown tree starts numbering its footnotes at one, even within a single transcript. */
export function scopeFootnotes(prefix: string, interactive: boolean) {
  return () => (tree: Root) => {
    function scope(parent: Element | Root) {
      for (const node of parent.children) {
        if (node.type !== "element") continue;
        const props = node.properties;
        if (typeof props.id === "string" && footnoteId.test(props.id)) {
          props.id = prefix + props.id;
          if (interactive && node.tagName === "li") props.tabIndex = -1;
        }
        if (props.dataFootnoteRef === true) {
          props.ariaDescribedBy = [prefix + "user-content-footnote-label"];
        }
        if (interactive && (props.dataFootnoteRef === true || props.dataFootnoteBackref === "")) {
          const href = props.href;
          if (typeof href === "string" && href.startsWith("#") && footnoteId.test(href.slice(1))) {
            props.href = `#${prefix}${href.slice(1)}`;
          }
        }
        scope(node);
      }
    }
    scope(tree);
  };
}
