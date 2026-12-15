import type { Element, Root as HastRoot } from "hast";
import type { Definition, Parent, Root as MdastRoot } from "mdast";

export interface MarkdownFileReference {
  target: string;
  kind: "inline_code" | "link";
}

declare module "hast" {
  interface ElementData {
    catchFileReference?: MarkdownFileReference;
  }
}

interface MarkdownFile {
  data: Record<string, unknown>;
}

function key(node: { position?: { start: { offset?: number }; end: { offset?: number } } }, tag: string) {
  const { start, end } = node.position ?? {};
  return start?.offset === undefined || end?.offset === undefined
    ? undefined
    : `${tag}/${start.offset}/${end.offset}`;
}

/** This only hints at file-shaped words; the core proves the original message and resolves it. */
function candidate(target: string, kind: MarkdownFileReference["kind"]): boolean {
  if (!target || target.length > 8192 || /\p{Cc}/u.test(target)) return false;
  if (target.startsWith("#") || target.startsWith("//")) return false;
  if (kind === "inline_code" && !inlinePath(target)) return false;
  const scheme = /^([a-z][a-z\d+.-]*):/iu.exec(target)?.[1];
  if (scheme && !target.startsWith("file://") && !/^[a-z]:[/\\]/iu.test(target)) {
    // Only numbers may follow a basename's first colon; URI destinations stay links or text.
    if (
      /^(?:https?|mailto|javascript|data|tel|vbscript)$/iu.test(scheme) ||
      !/^\d+(?::\d+)?$/u.test(target.slice(scheme.length + 1))
    )
      return false;
  }
  return kind === "link" || /[/\\.:#]/u.test(target);
}

/** Complete JSON objects/arrays and ambiguous expressions stay plain inline code. */
function inlinePath(target: string): boolean {
  if (inlineJson(target)) return false;
  if (/^!?\[.*\]\(.*\)$/u.test(target)) return false;
  if (/^\$(?:[a-z_]\w*|\{[a-z_]\w*\})(?=[/\\]|$)/iu.test(target)) return false;
  // Bare dotted calls and numeric versions are code/value cues, not optional filename hints.
  // A path component or explicit location disambiguates a literal filename; Markdown links need no hint.
  if (/^[\p{L}_$][\p{L}\p{N}_$]*(?:(?:\.|\?\.)[\p{L}_$][\p{L}\p{N}_$]*)*(?:\?\.)?\s*\(.*\)$/u.test(target))
    return false;
  // Textual dotted suffixes can be filename extensions; only numeric suffix components are value cues.
  if (/^v?\d+(?:\.\d+)+(?:-[\da-z-]+(?:\.\d+)*)?(?:\+[\da-z-]+(?:\.\d+)*)?$/iu.test(target)) return false;
  // Prefixes do not disambiguate expressions; filename punctuation without a word boundary stays literal.
  if (/\s[;&|<>]|[;&|<>]\s|(?:^|\s)\d*[<>]/u.test(target)) return false;
  return !/\$\(|`[^`]*`/u.test(target);
}

/** The candidate bound already limits parsing; explicit paths and Markdown destinations stay literal. */
function inlineJson(target: string): boolean {
  if (!/^\s*(?:\{|\[)/u.test(target)) return false;
  try {
    JSON.parse(target);
    return true;
  } catch {
    return false;
  }
}

/** Positions belong to this processing call's VFile, including Streamdown's individual blocks. */
export function collectFileReferences() {
  return (tree: MdastRoot, file: MarkdownFile) => {
    const references = new Map<string, MarkdownFileReference>();
    const definitions = new Map<string, Definition>();
    function collect(parent: Parent) {
      for (const node of parent.children) {
        if (node.type === "definition" && !definitions.has(node.identifier)) {
          definitions.set(node.identifier, node);
        }
        if ("children" in node) collect(node);
      }
    }
    collect(tree);
    function visit(parent: Parent, inLink = false) {
      for (const node of parent.children) {
        const link = node.type === "link" || node.type === "linkReference";
        const kind = node.type === "inlineCode" ? "inline_code" : link ? "link" : undefined;
        const target =
          node.type === "inlineCode"
            ? node.value
            : node.type === "link"
              ? node.url
              : node.type === "linkReference"
                ? definitions.get(node.identifier)?.url
                : undefined;
        if (!inLink && kind && target && candidate(target, kind)) {
          const position = key(node, kind === "inline_code" ? "code" : "a");
          if (position) references.set(position, { target, kind });
        }
        if ("children" in node) visit(node, inLink || link);
      }
    }
    visit(tree);
    file.data.catchFileReferences = references;
  };
}

/** The sanitizer retains source positions; attach app data only after its unchanged policy ran. */
export function attachFileReferences() {
  return (tree: HastRoot, file: MarkdownFile) => {
    const references = file.data.catchFileReferences;
    if (!(references instanceof Map)) return;
    const matched: ReadonlyMap<string, unknown> = references;
    function visit(parent: HastRoot | Element) {
      for (const node of parent.children) {
        if (node.type !== "element") continue;
        if (node.tagName === "code" || node.tagName === "a") {
          const position = key(node, node.tagName);
          const reference = position ? matched.get(position) : undefined;
          if (isReference(reference)) node.data = { ...node.data, catchFileReference: reference };
        }
        visit(node);
      }
    }
    visit(tree);
  };
}

export function fileReference(node: Element | undefined): MarkdownFileReference | undefined {
  const reference = node?.data?.catchFileReference;
  return isReference(reference) ? reference : undefined;
}

function isReference(value: unknown): value is MarkdownFileReference {
  return (
    !!value &&
    typeof value === "object" &&
    "target" in value &&
    typeof value.target === "string" &&
    "kind" in value &&
    (value.kind === "inline_code" || value.kind === "link")
  );
}
