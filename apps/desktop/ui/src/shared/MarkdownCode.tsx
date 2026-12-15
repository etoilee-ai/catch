import { createContext, useContext, lazy, Suspense, type ReactNode, type ComponentProps } from "react";
import type { ExtraProps } from "streamdown";
import { canHighlight, syntaxLanguage } from "../lib/syntax";

export type CodeFrameProps = { label: string; text: string; children: ReactNode };
export const MarkdownCodeFrame = createContext<((props: CodeFrameProps) => ReactNode) | null>(null);

export const MarkdownStreaming = createContext(false);
const HighlightedCode = lazy(() =>
  import("./HighlightedCode").catch(() => ({ default: ({ text }: { text: string }) => <code>{text}</code> })),
);

export function MarkdownCodeText({ label, text, children }: CodeFrameProps) {
  const language = syntaxLanguage(label);
  if (language === "text" || !canHighlight(text)) return children;
  return (
    <Suspense fallback={children}>
      <HighlightedCode text={text} language={language} />
    </Suspense>
  );
}

export function MarkdownCode({ node, children, ...props }: ComponentProps<"pre"> & ExtraProps) {
  const streaming = useContext(MarkdownStreaming);
  const code = node?.children[0];
  const child = code?.type === "element" && code.tagName === "code" ? code : undefined;
  const text =
    child?.children.length === 1 && child.children[0]?.type === "text" ? child.children[0].value : undefined;
  const classes = child?.properties.className;
  const label = Array.isArray(classes)
    ? classes.find((value) => String(value).startsWith("language-"))
    : undefined;
  const name = String(label ?? "").slice("language-".length);
  const frame = useContext(MarkdownCodeFrame);
  const block = (
    <pre {...props}>
      {!streaming && text !== undefined ? (
        <MarkdownCodeText label={name} text={text}>
          {children}
        </MarkdownCodeText>
      ) : (
        children
      )}
    </pre>
  );
  return frame && text !== undefined ? frame({ label: name, text, children: block }) : block;
}
