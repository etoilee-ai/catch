import type { Root } from "mdast";
import { Lexer, type MarkedToken, type Token } from "marked";
import { decodeString } from "micromark-util-decode-string";
import {
  createContext,
  useContext,
  useId,
  useMemo,
  type ComponentProps,
  type MouseEvent,
  type ReactNode,
} from "react";
import {
  Streamdown,
  defaultRehypePlugins,
  defaultRemarkPlugins,
  type Components,
  type ExtraProps,
} from "streamdown";

import { oneLine } from "../lib/format";
import { defineMessages, useMessages } from "../lib/i18n";
import { hideMarkdownComments } from "./markdownComments";
import { markSourceLocation, type MarkdownLocation } from "./markdownLocation";
import { scopeFootnotes } from "./markdownFootnotes";
import {
  attachFileReferences,
  collectFileReferences,
  fileReference,
  type MarkdownFileReference,
} from "./markdownFileReferences";
import { MarkdownCode, MarkdownStreaming } from "./MarkdownCode";
import "./MarkdownContent.css";

const messages = defineMessages(
  {
    code: (lines: number) => `‹代码 ${lines} 行›`,
    footnotes: "脚注",
    previewFile: (target: string) => `预览文件：${target}`,
    backToReference: (index: number, occurrence: number) =>
      `返回脚注引用 ${index + 1}${occurrence > 1 ? `-${occurrence}` : ""}`,
  },
  {
    code: (lines: number) => `‹code, ${lines} ${lines === 1 ? "line" : "lines"}›`,
    footnotes: "Footnotes",
    previewFile: (target) => `Preview file: ${target}`,
    backToReference: (index, occurrence) =>
      `Back to reference ${index + 1}${occurrence > 1 ? `-${occurrence}` : ""}`,
  },
);

const safeRehypePlugins = [defaultRehypePlugins.sanitize!, defaultRehypePlugins.undoubleClobberPrefix!];
const readingRemarkPlugins = [...Object.values(defaultRemarkPlugins), hideMarkdownComments];
const LinkAction = createContext<((url: string) => void) | undefined>(undefined);
export type FileReferenceAction = (reference: MarkdownFileReference, trigger: HTMLButtonElement) => void;
const FileAction = createContext<FileReferenceAction | undefined>(undefined);
const components = {
  a: Link,
  img: ImageAlt,
  code: ReferenceCode,
  pre: MarkdownCode,
  strong: "strong",
  table: MarkdownTable,
} satisfies Components;
const previewComponents = {
  ...components,
  pre: FoldedCode,
  table: "table",
  br: () => " ",
} satisfies Components;

/** Renders Markdown locally. Previews flatten blocks and let the caller choose the line limit. */
export function MarkdownContent({
  text,
  className,
  preview = false,
  streaming = false,
  preserveSource = false,
  onOpenLink,
  onOpenFile,
  allowedElements,
  transformMarkdown,
  location,
}: {
  text: string;
  className?: string;
  preview?: boolean;
  streaming?: boolean;
  /** Retains authored line breaks and literal HTML when showing a prompt. */
  preserveSource?: boolean;
  onOpenLink?: (url: string) => void;
  onOpenFile?: FileReferenceAction;
  allowedElements?: readonly string[];
  /** Select content after comments are hidden and before links are rendered. */
  transformMarkdown?: (tree: Root) => void;
  location?: MarkdownLocation;
}) {
  const id = useId();
  const t = useMessages(messages);
  // Repaired streaming syntax is not necessarily present in the authored message yet.
  const references = onOpenFile !== undefined && !streaming && !preview;
  const locatedText = location ? text : undefined;
  const rehypePlugins = useMemo(
    () => [
      ...safeRehypePlugins,
      ...(location && locatedText !== undefined ? [markSourceLocation(locatedText, location)] : []),
      scopeFootnotes(`markdown${id}-`, !preview),
      ...(references ? [attachFileReferences] : []),
    ],
    [id, preview, references, location, locatedText],
  );
  const remarkPlugins = useMemo(() => {
    const base = preserveSource ? Object.values(defaultRemarkPlugins) : readingRemarkPlugins;
    if (!transformMarkdown && !references) return preserveSource ? undefined : base;
    return [
      ...base,
      ...(transformMarkdown ? [() => transformMarkdown] : []),
      ...(references ? [collectFileReferences] : []),
    ];
  }, [preserveSource, references, transformMarkdown]);
  const options = useMemo(() => ({ footnoteLabel: t.footnotes, footnoteBackLabel: t.backToReference }), [t]);
  return (
    <LinkAction value={onOpenLink}>
      <MarkdownStreaming value={streaming}>
        <FileAction value={references ? onOpenFile : undefined}>
          <Streamdown
            mode={streaming ? "streaming" : "static"}
            isAnimating={streaming}
            controls={false}
            skipHtml
            className={className === undefined ? "markdown-content" : `markdown-content ${className}`}
            data-preview={preview || undefined}
            data-preserve-source={preserveSource || undefined}
            rehypePlugins={rehypePlugins}
            remarkPlugins={remarkPlugins}
            remarkRehypeOptions={options}
            allowedElements={allowedElements}
            unwrapDisallowed={allowedElements !== undefined}
            components={preview ? previewComponents : components}
          >
            {text}
          </Streamdown>
        </FileAction>
      </MarkdownStreaming>
    </LinkAction>
  );
}

function ReferenceButton({ reference, children }: { reference: MarkdownFileReference; children: ReactNode }) {
  const open = useContext(FileAction);
  const t = useMessages(messages);
  return (
    <button
      type="button"
      tabIndex={0}
      className="markdown-file-reference"
      aria-label={t.previewFile(reference.target)}
      title={t.previewFile(reference.target)}
      onClick={(event) => open?.(reference, event.currentTarget)}
    >
      {children}
    </button>
  );
}

function ReferenceCode({ node, children, ...props }: ComponentProps<"code"> & ExtraProps) {
  const open = useContext(FileAction);
  const reference = fileReference(node);
  return (
    <code {...props}>
      {open && reference ? <ReferenceButton reference={reference}>{children}</ReferenceButton> : children}
    </code>
  );
}

function MarkdownTable({ node: _node, ...props }: ComponentProps<"table"> & ExtraProps) {
  return (
    <div className="markdown-table">
      <table {...props} />
    </div>
  );
}

function FoldedCode({ node }: ExtraProps) {
  const t = useMessages(messages);
  const code = node?.children[0];
  const text = code?.type === "element" ? code.children[0] : undefined;
  const lines = text?.type === "text" ? codeLines(text.value.replace(/\n$/u, "")) : 0;
  return <span data-folded-code>{t.code(lines)}</span>;
}

/** Hidden tooltips need readable descriptions without mounting a Markdown tree for every row. */
export function useMarkdownDescription(text: string | null): string {
  const { code } = useMessages(messages);
  return useMemo(() => (text === null ? "" : oneLine(markdownText(Lexer.lex(text), code))), [text, code]);
}

function codeLines(text: string): number {
  return text === "" ? 0 : text.split("\n").length;
}

function markdownText(tokens: Token[], code: (lines: number) => string): string {
  return (tokens as MarkedToken[])
    .map((token) => {
      switch (token.type) {
        case "code":
          return ` ${code(codeLines(token.text))} `;
        case "br":
        case "space":
        case "hr":
          return " ";
        case "def":
        case "checkbox":
          return "";
        case "list":
          return markdownText(token.items, code);
        case "table":
          return [token.header, ...token.rows]
            .flat()
            .map((cell) => markdownText(cell.tokens, code))
            .join(" ");
        case "heading":
        case "paragraph":
        case "blockquote":
        case "list_item":
          return `${markdownText(token.tokens, code)} `;
        case "text":
          return token.tokens === undefined ? decodeString(token.text) : markdownText(token.tokens, code);
        case "link":
          return token.autolink ? token.text : markdownText(token.tokens, code);
        default:
          return "tokens" in token ? markdownText(token.tokens, code) : token.text;
      }
    })
    .join("");
}

function ImageAlt({ alt, node }: ComponentProps<"img"> & ExtraProps) {
  // A standalone image may have no paragraph to carry its source location.
  const offset = node?.properties.dataExcerptOffset;
  return typeof offset === "number" ? <span data-excerpt-offset={offset}>{alt}</span> : alt;
}

function Link({ href, children, node, ...props }: ComponentProps<"a"> & ExtraProps) {
  const onOpenLink = useContext(LinkAction);
  const onOpenFile = useContext(FileAction);
  const reference = fileReference(node);
  if (onOpenFile && reference) return <ReferenceButton reference={reference}>{children}</ReferenceButton>;
  if (
    href?.startsWith("#markdown") &&
    (node?.properties.dataFootnoteRef === true || node?.properties.dataFootnoteBackref === "")
  ) {
    const jump = (event: MouseEvent<HTMLAnchorElement>) => {
      event.preventDefault();
      const target = document.getElementById(href.slice(1));
      target?.focus({ preventScroll: true });
      target?.scrollIntoView({ block: "nearest" });
    };
    return (
      <a {...props} className="markdown-link" href={href} onClick={jump}>
        {children}
      </a>
    );
  }
  if (onOpenLink === undefined || href === undefined || !/^https?:\/\//iu.test(href)) {
    return <span>{children}</span>;
  }

  const open = (event: MouseEvent<HTMLAnchorElement>) => {
    event.preventDefault();
    onOpenLink(event.currentTarget.href);
  };

  return (
    <a
      className="markdown-link"
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      onClick={open}
      onAuxClick={(event) => {
        if (event.button === 1) open(event);
      }}
    >
      {children}
    </a>
  );
}
